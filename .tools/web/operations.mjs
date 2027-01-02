// Real controller, journal and Runtime. The test image serves one synthetic row on loopback.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { openBrowser, work } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';

const [image, network] = process.argv.slice(2);
assert.match(network, /^sacty-probe-[0-9]+-[0-9]+$/);
assert.equal(image, network + ':trial');
const marker = 'synthetic-operation-sample';
const app = await prepare(({ env }) => {
  env.ROW_DEMO = marker;
  return `version: 1
defaults: {backend: local}
projects:
  inventory: {source: notes}
providers:
  codex: {auth: {mode: api-key, secret: 'env:ROW_DEMO'}}
backends:
  local: {kind: docker, image: '${image}', network: ${network}, workspace: task}
operations:
  stock:
    project: inventory
    backend: local
    label: "Item A"
    effect: "Storefront availability"
    adapter: json-field
    resource: http://127.0.0.1:14682/row/8
    field: status
    route: standard
    secret: env:ROW_DEMO
    values: [open, closed]
`;
});
let browser;
try {
  await app.launch();
  const choices = JSON.parse(
    execFileSync(
      'bin/sacty-v2',
      ['-server', app.origin, '-access-ref', 'env:TEST_CLI_ACCESS', '-json', 'operations'],
      { env: { PATH: process.env.PATH, TEST_CLI_ACCESS: app.token } },
    ),
  );
  assert.equal(choices[0].connection, 'stock');
  assert.ok(!JSON.stringify(choices).includes('127.0.0.1'));
  browser = await openBrowser({
    origin: app.origin,
    out: app.screens,
    secrets: [app.token, app.adminToken, marker],
  });
  const { ui } = browser;
  await ui.visit(app.origin + '/#key=' + app.token);
  await ui.language('ja');
  await ui.click('登録済みの操作');
  await ui.choose('接続と対象', 'stock');
  await ui.fill('あなたの指示', '現在の受付状態を調べてください');
  await ui.see(['外部の内容は変更しません', 'Storefront availability']);
  await ui.click('現在値を読む');
  await ui.see(['現在値を確認しました', 'open'], undefined, work);
  const first = app.tasks()[0].id;
  assert.equal((await app.detail(first)).task.operation.result, 'read');
  await ui.click('結果を参照して別の依頼を作る');
  await ui.fill('あなたの指示', '在庫受付を終了してください');
  await ui.choose('変更後の値', 'closed');
  await ui.screens('operation-request', ['field', '依頼する操作']);
  await ui.language('en');
  await ui.see(['New value', 'Request update']);
  await ui.click('Request update');
  await ui.see(['Update verified', 'Before', 'Verified value', 'closed'], undefined, work);
  await ui.screens('operation-result', ['button', 'Open previous request']);
  const second = app.tasks().find((item) => item.id !== first).id;
  const detail = await app.detail(second);
  assert.equal(detail.task.operation.result, 'applied');
  assert.equal(detail.task.operation.previous, first);
  assert.ok(!JSON.stringify(detail).includes(marker));
  await ui.click('Open previous request');
  await ui.see('Current value checked');
  assert.equal((await app.detail(first)).task.operation.result, 'read');
  await ui.quiet();
  console.log('PASS two tasks, remote CLI, prior result, verified field and no duplicate update');
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
