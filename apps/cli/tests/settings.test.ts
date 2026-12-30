import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { parseJson } from '@sacty/contracts/json';

import { directory, includes, refused, start } from './support.js';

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
  assert.match(started.output, /^設定を確認しました。対象 1 \/ 規約 1 \/ 実行先 1 \/ 担当 \d+\n$/);
  assert.equal(started.opened.length, 0);

  const json = start(['-json', '-config', file, 'check']);
  await json.done;
  includes(json.output, ['"projects": 1', '"backends": 1', '"base": "']);
  await refused(start(['-config', file, 'check', 'extra']).done, /引数/);
  await refused(start(['-config', join(file, '../missing.yaml'), 'check']).done, /設定ファイル/);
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
