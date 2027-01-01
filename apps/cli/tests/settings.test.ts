import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { parseJson } from '@sacty/contracts/json';

import { row } from '../src/extra/output.js';
import { directory, includes, output, refused, start } from './support.js';

const settings = `version: 1
defaults: {backend: local, context: base}
projects:
  shop: {path: ./shop, checks: [[node, --test]]}
contexts:
  base: {layers: [guide]}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET'}}
backends:
  local: {kind: docker, image: worker:test}
`;

async function fixture(t: TestContext): Promise<string> {
  const path = await directory(t);
  await mkdir(join(path, 'guide'));
  await writeFile(join(path, 'guide/rules.md'), '必要な範囲に絞る。');
  await writeFile(join(path, 'sacty-v2.yaml'), settings);
  return join(path, 'sacty-v2.yaml');
}

test('the settings are checked without a journal or a secret', async (t) => {
  const file = await fixture(t);
  const started = start(['-config', file, 'check']);
  await started.done;
  assert.match(
    started.output,
    /^設定を確認しました。対象 1 \/ 規約 1 \/ 実行先 1 \/ 担当 \d+\nAI の送信先\u3000Codex（OpenAI、API キー）\n$/,
  );
  assert.equal(started.opened.length, 0);

  const json = start(['-json', '-config', file, 'check']);
  await json.done;
  includes(json.output, ['"projects": 1', '"backends": 1', '"base": "']);
  await refused(start(['-config', file, 'check', 'extra']).done, /引数/);
  await refused(start(['-config', join(file, '../missing.yaml'), 'check']).done, /設定ファイル/);
});

test('the check tells who can receive the code, without the reference to a secret', async (t) => {
  const file = await fixture(t);
  const claude = "  claude: {auth: {mode: subscription, secret: 'env:SACTY_TEST_OTHER'}}\n";
  const both = settings.replace('backends:\n', `${claude}backends:\n`);
  await writeFile(file, both);
  const text = await output(['-config', file, 'check']);
  includes(text, [
    row('AI の送信先', 'まず Codex（OpenAI、API キー）'),
    '自動で Claude Code（Anthropic、定額契約）に引き継ぐことがあります。依頼やコードは両方に渡り得ます。',
  ]);
  const json = await output(['-json', '-config', file, 'check']);
  assert.deepEqual((JSON.parse(json) as { recipients: unknown }).recipients, [
    { provider: 'codex', auth: 'api-key' },
    { provider: 'claude', auth: 'subscription' },
  ]);
  for (const shown of [text, json]) assert.ok(!shown.includes('SACTY_TEST_'));

  // Both are connected for the simulated CLI as well, but nothing leaves for an AI.
  await writeFile(file, both.replace('worker:test', 'sacty-v2-demo:dev'));
  const demo = await output(['-config', file, 'check']);
  includes(demo, [row('AI の送信先', 'なし', 'デモ応答だけを使う設定です')]);
  assert.ok(!demo.includes('OpenAI') && !demo.includes('引き継ぐ'));
});

test('the check names every repository that receives a draft without an approval', async (t) => {
  const file = await fixture(t);
  const read = async () =>
    JSON.parse(await output(['-json', '-config', file, 'check'])) as { pr_first?: Record<string, string> };
  // Without a repository on GitHub, the change is received as a patch.
  assert.ok(!('pr_first' in (await read())));
  assert.ok(!(await output(['-config', file, 'check'])).includes('PR 方式'));

  // The repository is all that it takes.
  const connected = settings.replace('{path: ./shop,', '{path: ./shop, github: example/shop,');
  await writeFile(file, connected);
  includes(await output(['-config', file, 'check']), [
    `${row('PR 方式の公開先', '検証後、差分の承認を待たずにドラフト PR を自動で作成')}\n${row('  shop', 'example/shop')}\n`,
  ]);
  assert.deepEqual((await read()).pr_first, { shop: 'example/shop' });

  // A project that only runs the demo is not named, although another one uses a real AI.
  const trial = '  trial: {path: ./trial, github: example/trial, backends: [demo], checks: [[node, --test]]}\n';
  const demo = '  demo: {kind: docker, image: sacty-v2-demo:dev}\n';
  // The backends are the last section of the settings.
  await writeFile(file, `${connected.replace('contexts:\n', `${trial}contexts:\n`)}${demo}`);
  assert.deepEqual((await read()).pr_first, { shop: 'example/shop' });
  assert.ok(!(await output(['-config', file, 'check'])).includes('example/trial'));

  // What the demo answers is never published.
  await writeFile(file, connected.replace('worker:test', 'sacty-v2-demo:dev'));
  assert.ok(!('pr_first' in (await read())));
  assert.ok(!(await output(['-config', file, 'check'])).includes('PR 方式'));
});

test('the former list of repositories is not ignored in silence, whatever it holds', async (t) => {
  const file = await fixture(t);
  for (const list of ['[]', '[example/shop]']) {
    await writeFile(file, `${settings}pr_first: ${list}\n`);
    const started = start(['-config', file, 'check']);
    await refused(started.done, /pr_first は廃止しました。.*削除/, list);
    assert.equal(started.output, '', list);
  }
});

test('registered projects are checked before an AI is connected', async (t) => {
  const file = join(await directory(t), 'operation.yaml');
  await writeFile(file, 'version: 1\n');
  const url = 'https://github.com/example/project-context.git';
  const register = (projects: Record<string, string>) => ({
    env: { SACTY_PROJECTS_JSON: JSON.stringify(projects) },
  });

  const good = start(['-config', file, 'check'], {}, register({ sacty: url }));
  await good.done;
  includes(good.output, [
    '対象 0 / 規約 1 / 実行先 1 / 担当 0\n登録 1（Git の内容は未確認）\n',
    '案内　AI の接続先がない',
  ]);
  includes(good.output, [
    '内容の確認　projects 名前\n',
    'GitHub の作業対象への開発では、検証後、差分の承認を待たずにドラフト PR を自動で作成します。',
  ]);
  assert.ok(!good.output.includes('AI の送信先'));
  assert.equal(good.opened.length, 0);
  const guidance = start(['-config', file, 'context', 'sacty'], {}, register({ sacty: url }));
  await refused(guidance.done, /projects sacty -context/);

  const mixed = { sacty: url, broken: 'https://synthetic@github.com/example/app', local: '/srv/app' };
  for (const json of [[], ['-json']]) {
    const started = start([...json, '-config', file, 'check'], {}, register(mixed));
    await refused(started.done, /使えない登録が 2 件/);
    // Everything is listed at once, and never the text that can hold a token.
    includes(started.output, ['broken: ', 'local: ']);
    assert.ok(!started.output.includes('synthetic'));
  }
  await refused(start(['-config', file, 'check'], {}, { env: { HOME: '' } }).done, /登録がありません/);
});

test('the composed guidance can be read by name or by default', async (t) => {
  const file = await fixture(t);
  for (const args of [['context'], ['context', 'base']]) {
    const started = start(['-config', file, ...args]);
    await started.done;
    includes(started.output, ['"context": "base"', '必要な範囲に絞る。', '"digest": "', '"versions": []']);
    assert.equal(typeof parseJson(started.output), 'object');
    assert.equal(started.opened.length, 0);
  }
  await refused(start(['-config', file, 'context', 'constructor']).done, /規約が見つかりません/);
  await refused(start(['-config', file, 'context', 'base', 'other']).done, /引数/);
});
