import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseConfig, standardConfig } from '@sacty/config/load';
import { resolveEnvironment } from '@sacty/domain/project';
import { isReadyFile } from '../../release/contents.js';
import { bundle, programs, root } from '../bundle.js';

const run = promisify(execFile);
const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const manual = read('docs/coexist-v1.md');

/** 資料にある、最初の行がその文字列で始まるコード。 */
function sample(start: string): string {
  const blocks = [...manual.matchAll(/^```\w+\n([^]*?)^```$/gm)].map(([, text]) => text);
  const found = blocks.filter((text) => text.startsWith(start));
  assert.equal(found.length, 1, start);
  return found[0];
}

async function contents(directory: string): Promise<unknown[]> {
  const names = (await readdir(directory)).sort();
  return Promise.all(
    names.map(async (name) => {
      const file = path.join(directory, name);
      return [name, (await stat(file)).mtimeMs, await readFile(file, 'base64')];
    }),
  );
}

test('資料のとおりに分けると、旧版の設定と DB に触れずに v2 が動く', { timeout: 60_000 }, async (t) => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), 'sacty-coexist-test-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const home = path.join(directory, 'home');
  const old = path.join(home, '.sacty');
  // 空白を含む場所でも動くことを、同時に確かめる。
  const trial = path.join(home, 'v2 の試用');
  for (const folder of [old, trial]) await mkdir(folder, { recursive: true });

  const program = path.join(directory, programs.cli);
  await writeFile(program, await bundle(path.join(root, 'apps/cli/src/main.ts')), { mode: 0o755 });
  const starter = sample('#!/bin/sh\n').replace('/opt/sacty-v2/bin/sacty-v2', `'${program}'`);
  assert.ok(starter.includes(program));
  await writeFile(path.join(trial, 'v2'), starter, { mode: 0o755 });
  await writeFile(path.join(trial, 'projects.yaml'), sample('# projects.yaml'));
  await writeFile(path.join(trial, 'sacty-v2.yaml'), sample('# sacty-v2.yaml'));

  // 旧版の設定と DB の代わり。設定は、v2 が登録として読めばエラーになる内容にする。
  await writeFile(path.join(old, 'config.yaml'), 'gateway: {}\n');
  const db = new DatabaseSync(path.join(old, 'synthetic.db'));
  db.exec('CREATE TABLE projects(id TEXT); INSERT INTO projects VALUES(1);');
  db.close();
  const before = await contents(old);

  const PATH = [path.dirname(process.execPath), process.env.PATH ?? ''].join(path.delimiter);
  // ほかの用途の環境変数が残ったシェルから起動しても、接続先は変わらない。
  const leftover = {
    SACTY_PROJECTS_JSON: '{}',
    SACTY_V2_SERVER: 'http://127.0.0.1:1',
    SACTY_V2_STATE: old,
    SACTY_V2_DB_DRIVER: 'postgres',
    SACTY_V2_DSN_REF: 'env:SACTY_TEST_UNSET',
  };
  const v2 = path.join(trial, 'v2');
  const plain = { cwd: directory, env: { HOME: home, PATH } };
  const options = { ...plain, env: { ...plain.env, ...leftover } };
  const state = path.join(home, '.sacty-v2');

  assert.match((await run(v2, ['check'], options)).stdout, /^登録 1（/m);
  assert.ok(!existsSync(state), 'check が履歴を作りました');
  // 名前を分けた登録から sacty-base を消すと、旧版と重なる名前を使うことを check が知らせる。
  const settings = path.join(trial, 'sacty-v2.yaml');
  const original = await readFile(settings, 'utf8');
  const renamed = original + sample('environments:');
  const lacking = renamed.replace(/^ {2}sacty-base:.*\n(?: {4}.*\n)+/m, '');
  assert.notEqual(lacking, renamed);
  const notice = /^案内.*environments に sacty-base がない.*sacty-base:dev/m;
  await writeFile(settings, renamed);
  assert.doesNotMatch((await run(v2, ['check'], options)).stdout, notice);
  await writeFile(settings, lacking);
  assert.match((await run(v2, ['check'], options)).stdout, notice);
  await writeFile(settings, original);
  // 切り戻し前の確認は、履歴がなければ作らずに断り、別の操作が作った空の履歴でも「残りなし」とは言わない。
  const outstanding = ['check', '-outstanding'];
  await assert.rejects(run(v2, outstanding, options), { code: 1, stderr: /履歴がありません/ });
  assert.ok(!existsSync(state), 'check -outstanding が履歴を作りました');
  assert.match((await run(v2, ['list'], options)).stdout, /^依頼はまだありません。$/m);
  assert.ok(existsSync(path.join(state, 'sacty-v2.db')));
  await assert.rejects(run(v2, outstanding, options), { code: 1, stderr: /1 件もない/ });

  // 保存先を変えるときは、資料のとおり -config の前に -state を加える。空でも、権限が 0700 でなければ断る。
  const place = path.join(trial, 'state');
  const moved = path.join(trial, 'v2-moved');
  await writeFile(moved, starter.replace(' -config ', ' -state "$here/state" -config '), { mode: 0o755 });
  await mkdir(place);
  await chmod(place, 0o755);
  await assert.rejects(run(moved, ['list'], options), { code: 1, stderr: /権限 0700/ });
  assert.deepEqual(await readdir(place), []);
  await chmod(place, 0o700);
  await run(moved, ['list'], options);
  assert.ok(existsSync(path.join(place, 'sacty-v2.db')));
  await rm(place, { recursive: true });
  await run(moved, ['list'], options);
  assert.equal((await stat(place)).mode & 0o777, 0o700);

  // 登録ファイルの指定を忘れても、旧版の設定を直すようには案内せず、始めない。
  const config = path.join(trial, 'sacty-v2.yaml');
  await assert.rejects(run(program, ['-config', config, 'list'], plain), {
    code: 1,
    stderr: /変更せずに残し.*SACTY_CONFIG/,
  });
  assert.deepEqual(await contents(old), before);
});

test('名前を分ける登録例は、標準の 6 種とイメージの名前だけが違う', () => {
  const builds = [...manual.matchAll(/^(.*)sh scripts\/images\.sh /gm)].map(([, before]) => before);
  assert.ok(builds.length > 0);
  // 付け忘れた行を写すと、v1.31.0 が使う名前を付け替える。
  for (const before of builds) assert.equal(before, 'IMAGE_TAG=v2 ');

  const renamed = parseConfig(sample('# sacty-v2.yaml') + sample('environments:'), root);
  const standard = Object.entries(standardConfig().environments ?? {});
  assert.equal(standard.length, 6);
  // 先に書いたものを優先するので、順序も比べる。
  assert.deepEqual(
    Object.entries(renamed.environments ?? {}),
    standard.map(([name, item]) => [name, { ...item, image: item.image.replace(/:dev$/, ':v2') }]),
  );
  // 実行先の image は標準のままでも、どの作業環境もその名前では動かない。
  for (const [name] of standard) {
    assert.match(resolveEnvironment(renamed, name, 'local').environment?.image ?? '', /:v2$/, name);
  }
});

test('切り替えでは、取り込みを止めて待ち、残ったタスクがないと確かめてから v2 に許可する', () => {
  const section = /^## 対象を切り替える\n([^]*?)^## /m.exec(manual)?.[1];
  assert.ok(section);
  const steps = [...section.matchAll(/^\d+\. (.+)$/gm)].map(([, step]) => step);
  const permitted = steps.findIndex((step) => step.includes('`git_access.repositories` に対象の URL を加え'));
  const detached = steps.findIndex((step) => step.includes('「対象」から、そのリポジトリを外します'));
  assert.ok(detached >= 0 && detached < permitted - 1);
  assert.match(steps[permitted - 1], /長く待ちます。.*終わっていないタスクが 0 件/);
});

// シェルに残すと、そこから起動する v1.31.0 にも渡る。起動用のファイルの中だけなら渡らない。
test('登録ファイルの指定を、シェルに残すようには案内しない', () => {
  const documents = globSync(['README*.md', 'docs/*.md', 'docs/{spec,user}/*.md'], { cwd: root });
  assert.ok(documents.includes(path.join('docs', 'git-project.md')));
  for (const name of documents) {
    const text = read(name).replace(/^#!\/bin\/sh\n[^]*?^```$/gm, '');
    assert.doesNotMatch(text, /export SACTY_(?:CONFIG|PROJECTS_JSON)\b/, name);
  }
});

test('Git での登録の手順は、すぐ使える配布物にあるものだけで進められる', () => {
  const guide = read('docs/git-project.md');
  const text = [...guide.matchAll(/^ *```sh\n([^]*?)^ *```$/gm)].map(([, commands]) => commands).join('');
  assert.doesNotMatch(text, /^ *(?:make|npm|npx) /m);
  const files = [...text.matchAll(/ ((?:scripts|examples)\/\S+)/g)].map(([, file]) => file);
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(existsSync(path.join(root, file)) && isReadyFile(file), file);
});

test('資料が使うコマンドと、目印にする名前が製品と一致する', () => {
  const usage = read('apps/cli/src/usage.ts');
  const commands = new Set([...manual.matchAll(/\.\/v2 (?:-json )?([a-z][a-z-]*)/g)].map(([, name]) => name));
  assert.ok(commands.size > 0);
  for (const name of commands) {
    assert.match(usage, new RegExp(`^ {2}(?:[a-z| ]+ )?${name}(?: |$)`, 'm'), name);
  }

  // 残った公開とコンテナを探す手掛かり。製品の側だけを変えると、見つからなくなる。
  for (const [text, file, definition] of [
    [
      "'feat/issue-*-sacty-*'",
      'packages/integrations/src/github/pull.ts',
      /`feat\/issue-\S+-sacty-\S+slice\(0, 16\)/,
    ],
    // PR を作るコンテナの中でも、同じ名前を組み立てる。
    [
      "'feat/issue-*-sacty-*'",
      'apps/runtime/src/github/publish.ts',
      /`feat\/issue-\S+-sacty-\S+slice\(0, 16\)/,
    ],
    ["'sacty-v2/*'", 'packages/integrations/src/definitions/proposals.ts', /'sacty-v2\/settings-'/],
    ["'sacty-v2/*'", 'packages/integrations/src/contextgit/edit.ts', /`sacty-v2\/context-\$/],
    [
      "'feat/issue-*-context-*'",
      'packages/integrations/src/contextgit/edit.ts',
      /`feat\/issue-\$\{issue\}-context-\$/,
    ],
    ['name=sacty-v2-', 'packages/domain/src/job/spec.ts', /'sacty-v2-git' : 'sacty-v2'/],
    // 手元の Docker で PR を作るコンテナには名前が付かないので、認証の置き場所と起動のコマンドで探す。
    ['--filter volume=/auth', 'packages/execution/src/docker-publisher.ts', /src=\$\{volume\},dst=\/auth,/],
    ['--filter volume=/auth', 'apps/cli/src/outstanding.ts', /docker ps -a --filter volume=\/auth /],
    ['/usr/local/bin/sacty-github', 'packages/execution/src/protocol.ts', /'\/usr\/local\/bin\/sacty-github'/],
    [
      '「GitHub か外部の接続先での確認が必要な依頼」',
      'apps/cli/src/outstanding.ts',
      /`GitHub か外部の接続先での確認が必要な依頼が \$/,
    ],
    ['「片付けた後は queued」', 'apps/cli/src/outstanding.ts', /`片付けた後は \$\{after\}`/],
    [
      './v2 intake-action ID -rev N -action pause',
      'apps/cli/src/usage.ts',
      /intake-action ID -rev N -action pause/,
    ],
    ['./v2 check -outstanding', 'apps/cli/src/usage.ts', /^ {2}check -outstanding /m],
    ['新しい 200 件', 'apps/cli/src/tasks.ts', /^const maxTasks = 200;$/m],
    ['`4780`', 'apps/control/src/startup/arguments.ts', /'127\.0\.0\.1:4780'/],
    [
      '「environments に sacty-base がない」',
      'packages/bootstrap/src/settings.ts',
      /environments に \$\{name\} がない/,
    ],
    ['「固定した実体」', 'apps/cli/src/show/detail.ts', /固定した実体/],
    [
      '「ローカルの Docker に指定イメージがありません」',
      'packages/integrations/src/environment/image.ts',
      /'ローカルの Docker に指定イメージがありません。/,
    ],
  ] as const) {
    assert.ok(manual.includes(text), text);
    assert.match(read(file), definition, text);
  }

  // 確認の表示には、どれも資料に片付け方がある。
  const headings = [...read('apps/cli/src/outstanding.ts').matchAll(/^ {4}heading: '(.+)',$/gm)];
  assert.ok(headings.length > 0);
  for (const [, heading] of headings) assert.ok(manual.includes(`   | ${heading} | `), heading);
});
