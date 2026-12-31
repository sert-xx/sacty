import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import type { Ports } from '@sacty/application/ports';
import { digest } from '@sacty/contracts/digest';
import type { Creator, NewInput } from '@sacty/contracts/task';

import { loadSettings } from '../src/settings.js';
import { openService, type OpenedService } from '../src/start.js';
import { git, tempDir } from './support.js';
import { advance, commitStock, connect, createWorker, criterion } from './worker-support.js';

const url = 'https://github.com/example/stock-context.git';
const definition = 'version: 1\nname: 在庫管理\ncontext: {format: sacty-v1, path: .}\n';
const connected = 'version: 1\nproviders: {codex: {auth: {mode: subscription}}}\n';
const creator: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };
const input: NewInput = {
  project: 'stock',
  mode: 'ask',
  title: '在庫の数え方',
  request: '規約に沿った数え方を教えてください。',
};

interface Place {
  dir: string;
  /** Commits files to the repository behind the registered URL, or to the one that others share. */
  put(files: Readonly<Record<string, string>>, name?: 'shared-rules'): Promise<string>;
  /** Replaces what the settings file says besides the connection to an AI. */
  configure(text: string): Promise<void>;
  /** Starts the product with these registrations. Without an AI, there is no settings file either. */
  open(registrations?: Readonly<Record<string, string>>, ai?: boolean): Promise<OpenedService>;
}

/** Git itself runs. Only the host of the URL is replaced by a directory of the test. */
async function place(t: TestContext): Promise<Place> {
  const dir = await tempDir(t);
  const [bin, served] = [join(dir, 'bin'), join(dir, 'served')];
  const locate = (name: string): string => join(served, 'example', `${name}.git`);
  await mkdir(bin);
  for (const repository of ['stock-context', 'shared-rules'].map(locate)) {
    await mkdir(repository, { recursive: true });
    git(repository, 'init', '-q', '--template=', '--initial-branch=main');
    git(repository, 'config', 'uploadpack.allowFilter', 'true');
  }

  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const script = `#!/bin/sh
if test "$GIT_ALLOW_PROTOCOL" = https; then export GIT_ALLOW_PROTOCOL=file; fi
exec '${real}' -c 'url.file://${served}/.insteadOf=https://github.com/' "$@"
`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  const { PATH = '' } = process.env;
  process.env.PATH = `${bin}:${PATH}`;
  t.after(() => {
    process.env.PATH = PATH;
  });

  const config = join(dir, 'operation.yaml');
  await writeFile(config, connected);
  const state = join(dir, 'state');
  return {
    dir,
    async put(files, name) {
      const repository = locate(name ?? 'stock-context');
      for (const [file, text] of Object.entries(files)) await writeFile(join(repository, file), text);
      git(repository, 'add', '--all');
      git(repository, 'commit', '-qm', 'fixture');
      return git(repository, 'rev-parse', 'HEAD');
    },
    configure: (text) => writeFile(config, connected + text),
    open(registrations = { stock: url }, ai = true) {
      const env = { HOME: dir, SACTY_PROJECTS_JSON: JSON.stringify(registrations) };
      const missing = { config: join(dir, 'sacty-v2.yaml'), optionalConfig: true, state } as const;
      return openService(ai ? { config, state } : missing, undefined, env);
    },
  };
}

/** What is left of a value after it was stored or sent. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

test('a request is accepted with exactly what its preview has shown', async (t) => {
  const { open, put } = await place(t);
  const head = await put({ 'sacty.project.yaml': definition, 'rules.md': '在庫数は推測しない\n' });
  const { close, service } = await open();
  t.after(close);

  const shown = await service.previewProject('stock');
  assert.deepEqual([shown.url, shown.commit, shown.definition.name], [url, head, '在庫管理']);
  assert.match(JSON.stringify(shown.context?.stages), /在庫数は推測しない/);
  assert.equal(shown.warnings, undefined);

  const request = { ...input, preview: shown.preview };
  const task = await service.create(request, 'first', creator);
  assert.deepEqual(task.definition, { url, commit: head, digest: shown.digest });
  assert.equal(task.context_digest, shown.context?.digest);
  assert.deepEqual(plain(await service.snapshotContext(task.id)), plain(shown.context));

  await put({ 'rules.md': '在庫数は必ず数える\n' });
  await assert.rejects(service.create(request, 'second', creator), { code: 'conflict' });
  assert.notEqual((await service.previewProject('stock')).preview, shown.preview);
  // The answer to the first request may have been lost.
  assert.equal((await service.create(request, 'first', creator)).id, task.id);
  assert.equal((await service.list(10)).length, 1);
});

test('a URL without guidance at the root can be used, and the preview says that none applies', async (t) => {
  const { open, put } = await place(t);
  await put({ 'README.md': '説明\n' });
  const { close, service } = await open();
  t.after(close);

  const { context, preview, warnings = [] } = await service.previewProject('stock');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /stock-context\.git: 読み取れる規約がこの場所にありません.*sacty\.project\.yaml/);
  const task = await service.create({ ...input, preview }, 'first', creator);
  assert.equal(task.context_digest, context?.digest);
  assert.deepEqual(plain(await service.snapshotContext(task.id)), plain(context));
});

test('without an AI, a registered project can be looked at but not worked on', async (t) => {
  const { dir, open, put } = await place(t);
  await put({ 'sacty.project.yaml': definition, 'rules.md': '在庫数は推測しない\n' });
  const { close, service } = await open(undefined, false);
  t.after(close);

  const shown = await service.previewProject('stock');
  assert.match(shown.stops?.[0].message ?? '', /AI の接続先がない.*providers/);
  assert.deepEqual(await service.projectContext('stock', 'stock'), shown.context);
  assert.ok(!JSON.stringify(shown).includes(dir));
  await assert.rejects(service.create(input, 'first', creator), ApplicationError);
  assert.deepEqual(await service.list(10), []);
});

test('a task is held while no project is registered, and continues at its own version', async (t) => {
  const { open, put } = await place(t);
  await put({ 'sacty.project.yaml': definition, 'rules.md': '在庫数は推測しない\n' });
  const first = await open();
  const { id, definition: accepted } = await first.service.create(input, 'first', creator);
  await first.close();

  const cleared = await open({});
  assert.match(cleared.notices?.[0] ?? '', /登録がすべて消されています/);
  await cleared.service.step(id);
  const held = await cleared.service.get(id);
  assert.deepEqual([held.state, held.problem?.code], ['blocked', 'unregistered']);
  const retry = { kind: 'retry', revision: held.revision } as const;
  await assert.rejects(cleared.service.act(id, retry, creator), { code: 'scope' });
  await cleared.close();

  await put({ 'rules.md': '後から変えた規約\n' });
  const restored = await open();
  t.after(restored.close);
  const task = await restored.service.act(id, retry, creator);
  assert.deepEqual([task.state, task.definition], ['queued', accepted]);
});

test('guidance on this host is fixed at intake, needs its permission and never shows its place', async (t) => {
  const { configure, dir, open, put } = await place(t);
  await put({ 'sacty.project.yaml': definition, 'rules.md': 'Git にある決まり\n' });
  const folder = join(dir, 'team-context');
  const write = (text: string): Promise<void> => writeFile(join(folder, 'rules.md'), text);
  await mkdir(folder);
  await write('手元にある決まり\n');
  const directories = `directories: ["${folder}"]`;
  const guidance = `guidance: {stock: {repo: "${folder}"}}`;
  await configure(`git_access: {${directories}, ${guidance}}\n`);

  const first = await open();
  const shown = await first.service.previewProject('stock');
  const stages = JSON.stringify(shown.context?.stages);
  assert.ok(stages.includes('手元にある決まり') && !stages.includes('Git にある決まり'), stages);
  const replaced = /手元の規約: .*登録した Git で決まる規約の代わりに/;
  assert.match(shown.warnings?.join('\n') ?? '', replaced);

  // An edit after the confirmation is not accepted unseen.
  await write('編集した決まり\n');
  const outdated = first.service.create({ ...input, preview: shown.preview }, 'first', creator);
  await assert.rejects(outdated, { code: 'conflict' });
  assert.deepEqual(await first.service.list(10), []);
  const confirmed = await first.service.previewProject('stock');
  const request = { ...input, preview: confirmed.preview };
  const task = await first.service.create(request, 'first', creator);
  assert.equal(task.context_digest, confirmed.context?.digest);
  const { history } = await first.service.detail(task.id);
  assert.match(history[0].detail, replaced);

  // The accepted request keeps its version, and a new one never gets the guidance in Git instead.
  await rm(folder, { recursive: true });
  const fixed = await first.service.snapshotContext(task.id);
  assert.deepEqual(plain(fixed), plain(confirmed.context));
  await assert.rejects(
    first.service.create(input, 'second', creator),
    (error) =>
      error instanceof ApplicationError &&
      error.message.includes('登録した Git の規約では代用しません') &&
      !error.message.includes(dir),
  );
  await first.close();

  await configure(`git_access: {${guidance}}\n`);
  const withdrawn = await open();
  await withdrawn.service.step(task.id);
  const held = await withdrawn.service.get(task.id);
  assert.deepEqual([held.state, held.problem?.code], ['blocked', 'forbidden']);
  const retry = { kind: 'retry', revision: held.revision } as const;
  await assert.rejects(withdrawn.service.act(task.id, retry, creator), { code: 'scope' });
  await withdrawn.close();
  assert.ok(!JSON.stringify([shown, confirmed, task, history, fixed, held]).includes(dir));

  // The permission alone lets it go on, whatever new requests use by now.
  await configure(`git_access: {${directories}}\n`);
  const restored = await open();
  t.after(restored.close);
  const resumed = await restored.service.act(task.id, retry, creator);
  assert.deepEqual([resumed.state, resumed.context_digest], ['queued', task.context_digest]);
  const { context, warnings } = await restored.service.previewProject('stock');
  assert.match(JSON.stringify(context?.stages), /Git にある決まり/);
  assert.equal(warnings, undefined);
});

test('work on a local copy never moves to another one, and continues once its own is assigned again', async (t) => {
  const { configure, dir, open, put } = await place(t);
  const code = 'https://git.example.org/team/app.git';
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '在庫数は推測しない\n',
    'repositories.yaml': `repositories: {web: {repository: "${code}", branch: main}}\n`,
  });
  const copies: string[] = [];
  for (const name of ['first-copy', 'second-copy']) {
    const copy = join(dir, name);
    await mkdir(copy);
    git(copy, 'init', '-q', '--template=', '--initial-branch=main');
    await writeFile(join(copy, 'stock.txt'), `${name}\n`);
    git(copy, 'add', '--all');
    git(copy, 'commit', '-qm', 'fixture');
    copies.push(copy);
  }
  const heads = copies.map((copy) => git(copy, 'rev-parse', 'HEAD'));
  const assign = (copy?: string): Promise<void> => {
    const checkouts = copy === undefined ? '' : `, checkouts: {"${code}": "${copy}"}`;
    return configure(`git_access: {repositories: ["${url}", "${code}"]${checkouts}}\n`);
  };
  const request: NewInput = { ...input, target: 'web' };

  await assign(copies[0]);
  const first = await open();
  const accepted = await first.service.create(request, 'first', creator);
  assert.equal(accepted.base, heads[0]);
  await first.close();

  await assign(copies[1]);
  const moved = await open();
  await moved.service.step(accepted.id);
  const held = await moved.service.get(accepted.id);
  assert.deepEqual([held.state, held.problem?.code, held.base], ['blocked', 'forbidden', heads[0]]);
  assert.ok(!JSON.stringify(held).includes(dir));
  const retry = { kind: 'retry', revision: held.revision } as const;
  await assert.rejects(moved.service.act(accepted.id, retry, creator), { code: 'scope' });
  // Only a new request starts from the copy that is assigned now.
  assert.equal((await moved.service.create(request, 'second', creator)).base, heads[1]);
  await moved.close();

  await assign();
  const removed = await open();
  await assert.rejects(removed.service.act(accepted.id, retry, creator), { code: 'scope' });
  await assert.rejects(removed.service.create(request, 'third', creator), { message: /git_access\.checkouts/ });
  await removed.close();

  await assign(copies[0]);
  const restored = await open();
  t.after(restored.close);
  const task = await restored.service.act(accepted.id, retry, creator);
  assert.deepEqual([task.state, task.base], ['queued', heads[0]]);
});

test('code without any check can be read, but not changed, and is never read unasked', async (t) => {
  const { configure, dir, open, put } = await place(t);
  const code = 'https://git.example.org/team/app.git';
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '在庫数は推測しない\n',
    'repositories.yaml': `repositories: {web: {repository: "${code}", branch: main}}\n`,
  });
  const copy = join(dir, 'copy');
  await mkdir(copy);
  git(copy, 'init', '-q', '--template=', '--initial-branch=main');
  await writeFile(join(copy, 'stock.txt'), '3\n');
  git(copy, 'add', '--all');
  git(copy, 'commit', '-qm', 'fixture');
  await configure(`git_access: {repositories: ["${url}", "${code}"], checkouts: {"${code}": "${copy}"}}\n`);
  const { close, service } = await open();
  t.after(close);

  const { faults, preview, read_only = {} } = await service.previewProject('stock');
  assert.deepEqual([faults, Object.keys(read_only)], [undefined, ['web']]);

  const research: NewInput = { ...input, mode: 'research', preview };
  const read = await service.create({ ...research, target: 'web' }, 'read', creator);
  assert.deepEqual([read.input.target, read.base], ['web', git(copy, 'rev-parse', 'HEAD')]);
  assert.deepEqual([read.stage, read.environment], ['respond', undefined]);
  const notes = await service.create(research, 'notes', creator);
  assert.deepEqual([notes.input.target, notes.notes_only], [undefined, true]);

  // The only target there is stands for a change, whether it is named or not.
  const plan: NewInput = { ...research, mode: 'plan' };
  for (const request of [plan, { ...plan, target: 'web' }]) {
    const refused = { code: 'scope', message: read_only.web.message };
    await assert.rejects(service.create(request, 'plan', creator), refused);
  }
  assert.equal((await service.list(10)).length, 2);
});

test('a request only gets the source paths of its target, and an error in them never widens it', async (t) => {
  const { configure, dir, open, put } = await place(t);
  const code = 'https://git.example.org/team/app.git';
  const define = (paths: string): Promise<string> =>
    put({
      'sacty.project.yaml': definition,
      'rules.md': '在庫数は推測しない\n',
      'repositories.yaml': `repositories: {web: {repository: "${code}", branch: main${paths}}}\n`,
    });
  const copy = join(dir, 'copy');
  await mkdir(join(copy, 'src'), { recursive: true });
  git(copy, 'init', '-q', '--template=', '--initial-branch=main');
  await writeFile(join(copy, 'src', 'stock.mjs'), '3\n');
  // Because of this link, the repository as a whole cannot be sent.
  await symlink('src', join(copy, 'link'));
  git(copy, 'add', '--all');
  git(copy, 'commit', '-qm', 'fixture');
  await configure(`git_access: {repositories: ["${url}", "${code}"], checkouts: {"${code}": "${copy}"}}\n`);
  const { close, service } = await open();
  t.after(close);

  const request: NewInput = { ...input, target: 'web' };
  const refused: [paths: string, message: RegExp][] = [
    ['', /リンクやサブモジュールは未対応/],
    [', source_paths: []', /web\.source_paths には1〜64件/],
    [', source_paths: [src, gone]', /source_paths の gone に送信可能なファイルがありません/],
  ];
  for (const [paths, message] of refused) {
    await define(paths);
    await assert.rejects(service.create(request, 'refused', creator), { message }, paths);
  }

  await define(', source_paths: [src]');
  const outside = { ...request, allowed_paths: ['link'] };
  await assert.rejects(service.create(outside, 'outside', creator), { code: 'scope' });
  const task = await service.create(request, 'accepted', creator);
  assert.deepEqual([task.source_paths, task.input.allowed_paths], [['src'], ['src']]);
  const files = { 'src/stock.mjs': { data: Buffer.from('3\n').toString('base64') } };
  assert.equal(task.source_digest, digest(files));
  assert.equal((await service.list(10)).length, 1);
});

test('a target that GitHub cannot list needs source paths, and questions without it go on', async (t) => {
  const { dir, open, put } = await place(t);
  const define = (paths: string): Promise<string> => {
    const target = `{repository: "${url}", environments: [nodejs], checks: [[node, --test]]${paths}}`;
    return put({
      'sacty.project.yaml': definition,
      'rules.md': '在庫数は推測しない\n',
      'repositories.yaml': `repositories: {web: ${target}}\n`,
    });
  };
  await define('');
  // The list of everything is cut off, but not that of one directory.
  const [tree, part, blob] = ['c', 'd', 'e'].map((digit) => digit.repeat(40));
  const directory = `{"path": "src", "type": "tree", "mode": "040000", "sha": "${part}"}`;
  const file = `{"path": "stock.mjs", "type": "blob", "mode": "100644", "sha": "${blob}", "size": 2}`;
  const script = `#!/bin/sh
case "$4" in
  */git/commits/*) echo "{\\"sha\\": \\"\${4##*/}\\", \\"tree\\": {\\"sha\\": \\"${tree}\\"}, \\"parents\\": []}" ;;
  */git/trees/${tree}) echo '{"sha": "${tree}", "truncated": false, "tree": [${directory}]}' ;;
  */git/trees/${tree}*) echo '{"sha": "${tree}", "truncated": true, "tree": []}' ;;
  */git/trees/${part}*) echo '{"sha": "${part}", "truncated": false, "tree": [${file}]}' ;;
  *) exit 1 ;;
esac
`;
  await writeFile(join(dir, 'bin', 'gh'), script, { mode: 0o755 });
  const { close, service } = await open();
  t.after(close);

  await assert.rejects(
    service.create({ ...input, mode: 'plan' }, 'first', creator),
    (error) =>
      error instanceof ApplicationError &&
      error.code === 'scope' &&
      /打ち切りました.*問題ではありません.*対象 web の source_paths に/.test(error.message) &&
      !error.message.includes('gh のログイン'),
  );
  assert.deepEqual(await service.list(10), []);
  assert.equal((await service.create(input, 'second', creator)).notes_only, true);

  const head = await define(', source_paths: [src]');
  const task = await service.create({ ...input, mode: 'plan' }, 'third', creator);
  assert.deepEqual([task.base, task.remote_source, task.input.environment], [head, true, 'nodejs']);
  assert.deepEqual([task.source_paths, task.input.allowed_paths], [['src'], ['src']]);
  assert.equal(task.environment?.survey.files, 1);
  // The settings only connect an AI. The target in Git alone leads to a draft.
  assert.deepEqual([task.github, task.pr_first], ['example/stock-context', true]);
  assert.deepEqual((await service.previewProject('stock')).pr_first, { web: 'example/stock-context' });
});

test('a target in Git gets its draft only while the project is registered', { timeout: 60_000 }, async (t) => {
  const { dir, put } = await place(t);
  const code = 'https://github.com/example/shop.git';
  const hosted = 'https://git.example.org/team/app.git';
  const targets = [
    `web: {repository: "${code}", branch: main}`,
    `app: {repository: "${hosted}", branch: main}`,
  ];
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '在庫数は推測しない\n',
    'repositories.yaml': `repositories: {${targets.join(', ')}}\n`,
  });
  const [web, app] = ['web-copy', 'app-copy'].map((name) => join(dir, name));
  for (const copy of [web, app]) {
    await mkdir(join(copy, 'src'), { recursive: true });
    git(copy, 'init', '-q', '--template=', '--initial-branch=main');
    await commitStock(copy, '5\n');
  }
  const options = { config: join(dir, 'operation.yaml'), state: join(dir, 'state') };
  const text = `version: 1
defaults: {backend: local, orchestration: false}
providers: {codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}}
backends: {local: {kind: docker, image: 'worker:test'}}
environments: {node: {image: 'worker:test', checks: [[node, --test]]}}
git_access:
  repositories: ["${url}", "${code}", "${hosted}"]
  checkouts: {"${code}": "${web}", "${hosted}": "${app}"}
`;
  await writeFile(options.config, text);

  const worker = createWorker();
  worker.stock = '0\n';
  /** The repository of every call that could create a draft. */
  const sent: (string | undefined)[] = [];
  const github: Ports['github'] = {
    issue: async () => assert.fail('no issue was given'),
    publish: async ({ task }) => {
      sent.push(task.github);
      return 'https://github.com/example/shop/pull/1';
    },
    inspectPullRequest: async () => ({ head: 'a'.repeat(40), status: 'open', draft: true }),
  };
  const start = async (registrations: Record<string, string> = { stock: url }): Promise<OpenedService> => {
    const env = { HOME: dir, SACTY_PROJECTS_JSON: JSON.stringify(registrations) };
    const { config } = await loadSettings(options, env);
    return connect(config, options.state, worker.backend, { github });
  };
  const request: NewInput = {
    project: 'stock',
    target: 'web',
    mode: 'quick',
    title: '在庫を表示する',
    criteria: [criterion],
  };

  const first = await start();
  t.after(first.close);
  assert.deepEqual((await first.service.previewProject('stock')).pr_first, { web: 'example/shop' });
  const accepted = await first.service.create(request, 'first', creator);
  assert.deepEqual([accepted.github, accepted.pr_first], ['example/shop', true]);
  await first.close();
  const { id } = accepted;
  const ready = await advance(() => start(), id);
  assert.equal(ready.state, 'ready', ready.problem?.message);

  const others: Record<string, string>[] = [{}, { stock: 'https://github.com/example/shared-rules.git' }];
  for (const registrations of others) {
    const { close, service } = await start(registrations);
    try {
      await service.work(true, t.signal);
      const { problem, revision, state } = await service.get(id);
      assert.deepEqual([state, problem?.code], ['ready', 'publish']);
      await assert.rejects(service.act(id, { kind: 'publish', revision }, creator), { code: 'scope' });
    } finally {
      await close();
    }
  }

  // The registration is back, but only a person repeats what has failed.
  const { close, service } = await start();
  t.after(close);
  await service.work(true, t.signal);
  assert.deepEqual(sent, []);
  const { revision } = await service.get(id);
  const published = await service.act(id, { kind: 'publish', revision }, creator);
  assert.deepEqual([published.state, sent], ['published', ['example/shop']]);

  // The same project has a target elsewhere, which leads to no draft.
  const elsewhere = await service.create({ ...request, target: 'app' }, 'second', creator);
  assert.equal(elsewhere.github, undefined);
  assert.equal('pr_first' in elsewhere, false);
});

test('a definition can be shown and compared without a permission to propose, and GitHub is not asked', async (t) => {
  const { dir, open, put } = await place(t);
  const log = join(dir, 'gh.log');
  await writeFile(join(dir, 'bin', 'gh'), `#!/bin/sh\necho called >>'${log}'\nexit 1\n`, { mode: 0o755 });
  const added = await put({ 'sacty.project.yaml': definition, 'rules.md': '在庫数は推測しない\n' });
  const head = await put({ 'rules.md': '在庫数は必ず数える\n' });
  const { close, service } = await open();
  t.after(close);

  const shown = await service.projectSettings('stock');
  assert.deepEqual([shown.url, shown.commit, shown.branch], [url, head, 'main']);
  assert.deepEqual(shown.files, { project: definition });
  assert.deepEqual(
    shown.history.map(({ commit }) => commit),
    [added],
  );
  const files = { project: definition.replace('在庫管理', '在庫') };
  const edit = { base: shown.digest, files, reason: '表示名を短くする' };
  const { change } = await service.editProject('stock', edit, creator);
  assert.match(change?.diff ?? '', /^\+name: 在庫$/m);
  assert.match(change?.unwritable ?? '', /git_access\.proposals/);
  assert.equal(change?.preview, undefined);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
});

test('a confirmed change needs the permission and the repository that it was confirmed with', async (t) => {
  const { configure, dir, open, put } = await place(t);
  const log = join(dir, 'gh.log');
  // There is no pull request yet. GitHub answers nothing else, and the test sees what was asked.
  const script = `#!/bin/sh
case "$4" in
  */pulls?state=all*) echo '[]' ;;
  *) echo "$4" >>'${log}'; exit 1 ;;
esac
`;
  await writeFile(join(dir, 'bin', 'gh'), script, { mode: 0o755 });
  const head = await put({ 'sacty.project.yaml': definition, 'rules.md': '在庫数は推測しない\n' });
  const permit = (...urls: readonly string[]): Promise<void> =>
    configure(`git_access: {proposals: ${JSON.stringify(urls)}}\n`);

  await permit(url);
  const first = await open();
  const { digest } = await first.service.projectSettings('stock');
  const files = { project: definition.replace('在庫管理', '在庫') };
  const edit = { base: digest, files, reason: '表示名を短くする' };
  const { change } = await first.service.editProject('stock', edit, creator);
  assert.ok(change?.preview);
  const confirmed = { ...edit, preview: change.preview };
  await first.close();

  await configure('');
  const withdrawn = await open();
  const forbidden = { code: 'scope', message: /git_access\.proposals/ };
  await assert.rejects(withdrawn.service.editProject('stock', confirmed, creator), forbidden);
  await withdrawn.close();

  // The name now leads to another repository, which has a permission of its own. With
  // the same commits in both, only the URL tells them apart.
  const [own, other] = ['stock-context', 'shared-rules'].map((name) =>
    join(dir, 'served', 'example', `${name}.git`),
  );
  git(other, 'pull', '-q', own, 'main');
  const otherUrl = 'https://github.com/example/shared-rules.git';
  await permit(url, otherUrl);
  const moved = await open({ stock: otherUrl });
  assert.equal((await moved.service.projectSettings('stock')).digest, digest);
  await assert.rejects(moved.service.editProject('stock', confirmed, creator), { code: 'conflict' });
  await moved.close();
  await assert.rejects(readFile(log), { code: 'ENOENT' });

  // With both back, the same confirmation goes to its own repository.
  await permit(url);
  const restored = await open();
  t.after(restored.close);
  const unanswered = { code: 'external', message: /同じ内容でもう一度/ };
  await assert.rejects(restored.service.editProject('stock', confirmed, creator), unanswered);
  assert.equal(await readFile(log, 'utf8'), `repos/example/stock-context/git/commits/${head}\n`);
});

test('a task whose guidance a list has granted is held without the list, and continues with it', async (t) => {
  const { configure, open, put } = await place(t);
  await put({ 'rules.md': '共通の決まり\n' }, 'shared-rules');
  const manifest = 'extends: https://github.com/example/shared-rules.git\n';
  await put({ 'sacty.project.yaml': definition, 'sacty-context.yaml': manifest });
  const list = 'git_access: {repositories: ["https://github.com/example/"]}\n';
  await configure(list);
  const first = await open();
  const accepted = await first.service.create(input, 'first', creator);
  await first.close();

  await configure('');
  const unlisted = await open();
  await unlisted.service.step(accepted.id);
  const held = await unlisted.service.get(accepted.id);
  assert.deepEqual([held.state, held.problem?.code], ['blocked', 'forbidden']);
  const retry = { kind: 'retry', revision: held.revision } as const;
  await assert.rejects(unlisted.service.act(accepted.id, retry, creator), { code: 'scope' });
  // A new request can read the same parent, because this reading proves that it needs no login.
  const fresh = await unlisted.service.create(input, 'second', creator);
  assert.equal(fresh.context_digest, accepted.context_digest);
  await unlisted.close();

  await put({ 'rules.md': '後から変えた決まり\n' }, 'shared-rules');
  await configure(list);
  const restored = await open();
  t.after(restored.close);
  const task = await restored.service.act(accepted.id, retry, creator);
  assert.deepEqual(
    [task.state, task.definition, task.context_digest],
    ['queued', accepted.definition, accepted.context_digest],
  );
});
