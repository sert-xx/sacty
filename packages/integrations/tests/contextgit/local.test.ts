import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import type { Settings } from '@sacty/application/ports';
import type { GitLayer } from '@sacty/contracts/config';
import { gitTimeoutMs } from '@sacty/system/worktree';

import { createContexts } from '../../src/contextgit.js';
import type { GitHubApi } from '../../src/contextgit.js';
import { saveLocal } from '../../src/contextgit/local.js';
import { commit, failsWith, git, repository, settings } from './support.js';

const offline: GitHubApi = () => Promise.reject(new Error('GitHub must not be used'));
const contexts = createContexts(offline);

const files = {
  'org/context.yaml': 'locked: {rules: [publication]}',
  'org/decisions/demo/scope.md': '画面にある項目のみ',
  'org/rules/publication.md': '公開は依頼者が承認する',
  'org/rules/style.md': '用語をそろえる',
  'org/skills/research/SKILL.md': '一次資料に当たる',
  '.sacty-v2/context.yaml': 'remove: {skills: [research]}\nreferences: {services: [wiki], environments: [web]}',
  '.sacty-v2/decisions/app/stock.md': '予約分を除外する',
  '.sacty-v2/decisions/other/malformed.md': 'x'.repeat(50 * 1024),
  '.sacty-v2/instructions/common.md': '簡潔に回答する',
  '.sacty-v2/instructions/implementation.md': '境界を試験する',
  '.sacty-v2/knowledge/product.md': '商品は倉庫ごとに管理する',
  '.sacty-v2/rules/style.md': '棚をロケーションと呼ぶ',
  '.sacty-v2/tools/mcp.yaml': 'mcp: [lookup]',
  '.sacty-v2/tools/ignore.sh': 'false',
  'global/README.md': '組織の規約',
  'src/main.ts': 'unrelated',
};

interface Fixture {
  dir: string;
  head: string;
  current: Settings;
  /** The layers can be changed before the first use. */
  org: GitLayer;
  app: GitLayer;
}

async function prepare(t: TestContext): Promise<Fixture> {
  const { dir, head } = await repository(t, files);
  git(dir, ['tag', '-a', '-m', 'fixture', 'v1', head]);
  const org: GitLayer = { name: 'org', path: dir, directory: 'org', ref: 'refs/tags/v1' };
  const app: GitLayer = {
    name: 'app',
    path: dir,
    directory: '.sacty-v2',
    ref: 'refs/heads/main',
    write: 'direct',
  };
  const single: GitLayer = { name: 'single', path: dir, directory: 'global', ref: head, stage: 'decide' };
  const allow = { services: ['wiki'], mcp: ['lookup'], environments: ['web'] };
  const project = { path: dir, branch: 'main', checks: [], max_files: 0, max_lines: 0 };
  const current = settings(
    { org: { git: [org] }, app: { extends: ['org'], allow, git: [app, single] } },
    { app: project },
  );
  return { dir, head, current, org, app };
}

/** Also true for a process that has ended but was not collected yet. */
function listed(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function load({ current }: Fixture, project?: string, pinned?: string) {
  const { app } = await contexts.load(current.config, ['app'], { project, commit: pinned });
  return app;
}

test('every layer is fixed to a commit and composed in order', async (t) => {
  const fixture = await prepare(t);
  const { versions = [], stages } = await load(fixture);
  assert.deepEqual(
    versions.map((version) => [version.name, version.commit]),
    ['org', 'app', 'single'].map((name) => [name, fixture.head]),
  );
  const { rules, skills, knowledge, references } = stages.implement ?? assert.fail();
  assert.deepEqual(
    rules.map(({ source, locked }) => [source, locked ?? false]),
    [
      ['org/rules/publication.md', true],
      ['app/rules/style.md', false],
      ['app/instructions/common.md', false],
      ['app/instructions/implementation.md', false],
    ],
  );
  assert.deepEqual(skills, {});
  assert.equal(knowledge?.product.text, '商品は倉庫ごとに管理する');
  assert.deepEqual(references, { mcp: ['lookup'], services: ['wiki'], environments: ['web'] });
  assert.equal(stages.review?.rules.length, 3);
  assert.equal(stages.decide?.rules.at(-1)?.source, 'single/README.md');
});

test('the editor gets the original text without the path on the host', async (t) => {
  const fixture = await prepare(t);
  const opened = await contexts.files(fixture.current.config, 'app');
  assert.equal(JSON.stringify(opened).includes(fixture.dir), false);
  assert.deepEqual(
    opened.layers.map(({ name }) => name),
    ['org', 'app', 'single'],
  );
  assert.deepEqual(Object.keys(opened.documents[1].files).sort(), [
    'context.yaml',
    'instructions/common.md',
    'instructions/implementation.md',
    'knowledge/product.md',
    'rules/style.md',
    'tools/mcp.yaml',
  ]);
});

test('only the decisions of the selected project are read', async (t) => {
  const fixture = await prepare(t);
  assert.equal((await load(fixture, 'app')).stages.decide?.knowledge?.stock, undefined);
  fixture.app.decisions = true;
  assert.equal((await load(fixture, 'app')).stages.decide?.knowledge?.stock.text, '予約分を除外する');
  assert.equal((await load(fixture)).stages.decide?.knowledge?.stock, undefined);
  await assert.rejects(load(fixture, 'other'), failsWith('read'));
});

test('a layer in the project itself uses the commit of the task', async (t) => {
  const fixture = await prepare(t);
  const latest = commit(fixture.dir, { ...files, '.sacty-v2/rules/style.md': '更新' });
  assert.equal((await load(fixture, 'app')).versions?.[1].commit, latest);
  const { versions = [], stages } = await load(fixture, 'app', fixture.head);
  assert.equal(versions[1].commit, fixture.head);
  assert.equal(stages.plan?.rules[1].text, '棚をロケーションと呼ぶ');
  await assert.rejects(load(fixture, 'unknown', fixture.head), failsWith('policy'));
});

test('a change is saved only as previewed and only on the displayed commit', async (t) => {
  const fixture = await prepare(t);
  const { current, head, dir } = fixture;
  const before = await load(fixture);
  const edit = {
    profile: 'app',
    layer: 'app',
    commit: head,
    file: 'knowledge/product.md',
    text: '倉庫間で移動可能',
  };
  const preview = await contexts.edit(current, edit);
  assert.equal(preview.commit, undefined);
  assert.equal(preview.path, '.sacty-v2/knowledge/product.md');
  assert.match(preview.diff, /^\+倉庫間で移動可能$/m);
  assert.equal(git(dir, ['rev-parse', 'main']), head);

  const confirmed = { ...edit, preview: preview.preview };
  await assert.rejects(contexts.edit({ ...current, revision: 2 }, confirmed), failsWith('conflict'));
  await assert.rejects(contexts.edit(current, { ...confirmed, text: '別の変更' }), failsWith('conflict'));
  const saved = await contexts.edit(current, confirmed);
  assert.equal(git(dir, ['rev-parse', 'main']), saved.commit);
  assert.equal(git(dir, ['rev-parse', 'main^']), head);
  assert.equal(git(dir, ['diff', '--name-only', head, 'main']), preview.path);
  const identity = 'Sacty <sacty-v2@example.invalid>';
  const people = git(dir, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', 'main']);
  assert.equal(people, `${identity}|${identity}`);
  await assert.rejects(contexts.edit(current, confirmed), failsWith('conflict'));

  const after = await load(fixture);
  assert.equal(after.digest, preview.digest);
  assert.notEqual(after.digest, before.digest);
  await assert.rejects(contexts.edit(current, { ...edit, commit: saved.commit ?? '' }), /変更がありません/);
});

test('a change has to be allowed and to compose', async (t) => {
  const { current, head } = await prepare(t);
  const edit = { profile: 'app', layer: 'app', commit: head };
  for (const [file, text] of [
    ['rules/publication.md', '無承認'],
    ['context.yaml', 'remove: {rules: [publication]}'],
    ['tools/mcp.yaml', 'mcp: [new-tool]'],
    ['rules/empty.md', '  '],
    ['knowledge/huge.md', 'a'.repeat(49 * 1024)],
  ]) {
    await assert.rejects(contexts.edit(current, { ...edit, file, text }), /^Error: 規約 app: /, file);
  }
  const valid = { ...edit, file: 'rules/new.md', text: '追加' };
  for (const change of [
    { file: 'tools/run.sh' },
    { file: '../rules.md' },
    { file: 'decisions/app/stock.md' },
    { layer: 'org' },
    { layer: 'missing' },
    { commit: 'main' },
    { issue: 1 },
    { issue: -1 },
  ]) {
    await assert.rejects(
      contexts.edit(current, { ...valid, ...change }),
      failsWith('policy'),
      JSON.stringify(change),
    );
  }
  await contexts.edit(current, valid);
});

test('a branch that is checked out is never moved', async (t) => {
  const { dir, head } = await repository(t, { 'README.md': '規約' }, false);
  const current = settings({
    app: { git: [{ name: 'app', path: dir, ref: 'refs/heads/main', write: 'direct' }] },
  });
  const edit = { profile: 'app', layer: 'app', commit: head, file: 'README.md', text: '変更' };
  const { preview } = await contexts.edit(current, edit);
  await assert.rejects(contexts.edit(current, { ...edit, preview }), failsWith('policy'));
  assert.equal(git(dir, ['rev-parse', 'main']), head);
});

test('a parent that conflicts with a child can be opened and repaired', async (t) => {
  const fixture = await prepare(t);
  const { current, dir, org } = fixture;
  Object.assign(org, { ref: 'refs/heads/main', write: 'direct' });
  const broken = commit(dir, { ...files, 'org/context.yaml': 'locked: {rules: [style]}' });
  await assert.rejects(load(fixture), /保護された規約 style/);
  await contexts.files(current.config, 'app');

  const text = 'locked: {rules: [publication]}\n';
  const edit = { profile: 'org', layer: 'org', commit: broken, file: 'context.yaml', text };
  const { preview } = await contexts.edit(current, edit);
  await contexts.edit(current, { ...edit, preview });
  await load(fixture);
});

test('an empty layer can be initialized but not used', async (t) => {
  const fixture = await prepare(t);
  fixture.app.directory = 'initial';
  await assert.rejects(load(fixture), /app: 対象の規約ファイルがありません/);
  const edit = {
    profile: 'app',
    layer: 'app',
    commit: fixture.head,
    file: 'instructions/common.md',
    text: '稼働条件を明記する',
  };
  const { preview } = await contexts.edit(fixture.current, edit);
  await contexts.edit(fixture.current, { ...edit, preview });
  await load(fixture);
});

test('shared material cannot take the name of a decision in the same stage', async (t) => {
  const { dir, head } = await repository(t, files);
  const decisions: GitLayer = {
    name: 'org',
    path: dir,
    directory: 'org',
    ref: head,
    decisions: true,
    stage: 'decide',
  };
  const team: GitLayer = {
    name: 'team',
    path: dir,
    directory: 'global',
    ref: 'refs/heads/main',
    write: 'direct',
  };
  const edit = { profile: 'app', layer: 'team', commit: head, file: 'knowledge/scope.md', text: '上限なし' };
  const other = settings({ app: { git: [decisions, { ...team, stage: 'respond' }] } });
  await contexts.edit(other, edit);
  const same = settings({ app: { git: [decisions, team] } });
  await assert.rejects(contexts.edit(same, edit), /共通資料 scope/);
});

test('each request reads the repository again', async (t) => {
  const fixture = await prepare(t);
  await load(fixture);
  await rename(join(fixture.dir, 'objects'), join(fixture.dir, 'offline'));
  await assert.rejects(load(fixture), failsWith('read'));
});

test('an interruption stops the reading', async (t) => {
  const { current } = await prepare(t);
  await assert.rejects(contexts.load(current.config, ['app'], {}, AbortSignal.abort()), failsWith('read'));
});

test('saving ends when Git hangs, also without a signal of the caller', async (t) => {
  const { dir, head } = await repository(t, { 'README.md': '規約' });
  const bin = await mkdtemp(join(tmpdir(), 'sacty-contextgit-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const started = join(bin, 'started');
  // It ends by itself, so that a missing limit fails this test instead of blocking it.
  const script = `#!/bin/sh\necho $$ >'${started}'\nexec sleep 30\n`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  const path = process.env.PATH ?? '';
  process.env.PATH = `${bin}:${path}`;
  t.after(() => {
    process.env.PATH = path;
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const update = { ref: 'refs/heads/main', base: head, path: 'README.md', text: '変更', title: 'docs' };
  const stopped = assert.rejects(saveLocal(dir, update), failsWith('write'));
  let output = '';
  for (let i = 0; i < 500 && !output.endsWith('\n'); i++) {
    await sleep(20);
    output = await readFile(started, 'utf8').catch(() => '');
  }
  const pid = Number(output);
  assert.ok(pid > 1, 'git did not start');
  t.mock.timers.tick(gitTimeoutMs);
  await stopped;
  // Nothing may still run at this moment. macOS answers EPERM for a group in
  // which only ended processes are left.
  assert.throws(() => process.kill(-pid, 0), { code: /^(?:ESRCH|EPERM)$/ });
  // An ended process stays listed until Node collects it in a later turn. The
  // wait is much shorter than the time after which the command ends by itself.
  for (let i = 0; i < 100 && listed(pid); i++) await sleep(20);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('the bundled examples work as a Git layer', async (t) => {
  const examples = fileURLToPath(new URL('../../../../examples/contexts/active-use', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'sacty-contextgit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(examples, dir, { recursive: true });
  git(dir, ['init', '-q', '--template=', '--initial-branch=main']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture']);
  const { config } = settings({ app: { git: [{ name: 'app', path: dir, ref: 'refs/heads/main' }] } });
  const { app } = await contexts.load(config, ['app'], {});
  assert.equal(app.stages.implement?.rules[0].source, 'app/instructions/implementation.md');
  assert.equal(app.stages.plan?.rules.length, 0);
});
