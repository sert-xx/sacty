// One isolated demo delivery observed from the browser and a second client.
// A person can use the report to start a draft without automatically applying anything.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { openBrowser } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';
import { taskSteps } from './smoke/tasks.mjs';

const app = await prepare(({ env, stock }) => {
  env.AUDIT_DEMO = 'synthetic';
  return `version: 1
defaults: {backend: local, timeout_seconds: 60}
projects:
  stock:
    path: "${stock}"
    branch: main
    checks: [[node, --test]]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
providers:
  claude: {auth: {mode: api-key, secret: 'env:AUDIT_DEMO'}}
  codex: {auth: {mode: api-key, secret: 'env:AUDIT_DEMO'}}
backends:
  local: {kind: docker, image: 'sacty-v2-demo:dev', network: none, workspace: task}
`;
});
let browser;
try {
  const { id } = app.cli(
    'create',
    '-project',
    'stock',
    '-mode',
    'quick',
    '-title',
    '出庫超過時の残数を0にする',
    '-criterion',
    '残数が負になる場合は0を返す',
  );
  await app.launch();
  const remote = (...args) =>
    JSON.parse(
      execFileSync(
        'bin/sacty-v2',
        ['-server', app.origin, '-access-ref', 'env:TEST_CLI_ACCESS', '-json', ...args],
        { env: { PATH: process.env.PATH, TEST_CLI_ACCESS: app.token } },
      ),
    );
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets: [app.token, app.adminToken] });
  const { ui } = browser;
  await ui.visit(app.origin + '/#key=' + app.token);
  await ui.language('ja');
  const steps = taskSteps({ app, ui });
  await steps.open(id);
  await steps.accept();
  await ui.click('完了監査');
  await ui.see('記録に異常の兆候なし');
  const receipt = remote('audit', id);
  assert.equal(receipt.advice, undefined);
  assert.deepEqual(receipt.scan.gaps, []);
  const first = receipt.scan.evidence.find((item) => item.ref?.startsWith('decision-'));
  assert(first);
  await ui.click(first.ref, 'section[aria-label="完了監査"]');
  await ui.see('記録を閉じる');
  await ui.click('記録を閉じる');
  await ui.click('不具合を関連付ける');
  await ui.choose('関連する原典', id + '/' + first.ref);
  const issue = '残数の小数表示を確認したいです。';
  await ui.fill('再現条件と実際の結果', issue);
  await ui.click('報告を保存');
  await ui.see([issue, 'AIによる原因候補と改善案'], undefined, 90000);
  const analyzed = remote('audit', id);
  assert.equal(analyzed.reports[0].ref, first.ref);
  assert.equal(analyzed.advice.state, 'received');
  await ui.screens('delivery-audit', ['css', 'section[aria-label="完了監査"]']);
  await ui.language('en');
  await ui.see([
    'Delivery audit',
    'Original records',
    'Record a decision',
    'Possible cause and suggested action from AI',
  ]);
  await ui.click('Record a decision');
  const reason = 'Check both quantities before changing the display.';
  await ui.fill('Reason for this decision', reason);
  const extra = '出庫数が小数のときだけ発生します。';
  remote(
    'audit-report',
    id,
    '-delivery',
    String(receipt.delivery.revision),
    '-rev',
    String(analyzed.revision),
    '-note',
    extra,
  );
  await ui.click('Save decision');
  await ui.see(['I checked the update', extra, 'A later report is not covered by this analysis.']);
  await ui.holds('Reason for this decision', reason);
  assert.equal(remote('audit', id).assessments, undefined);
  await ui.click('I checked the update');
  await ui.click('Save decision');
  await ui.see('Draft a follow-up');
  const kept = remote('audit', id);
  assert.equal(kept.assessments[0].reports, 2);
  assert.equal(kept.assessments[0].choice, 'keep');
  assert.equal(kept.advice.attempt, 1);
  await ui.screens('delivery-decision', ['css', 'section[aria-label="Delivery audit"]']);
  await ui.language('ja');
  await ui.click('次の依頼を下書き');
  await ui.heading('新しい依頼');
  const draft = await ui.field('何を実現したいですか');
  assert.ok(
    draft.value.includes(extra) &&
      draft.value.includes(id + '@' + receipt.delivery.revision) &&
      draft.value.includes(reason),
  );
  assert.equal(app.tasks().length, 1);
  assert.equal((await app.detail(id)).task.revision, receipt.delivery.revision);
  await ui.quiet();
  app.untouched();
  console.log(
    'A delivery audit links to a decision. A concurrent report keeps the draft and prevents a stale assessment. Follow-up was not sent.',
  );
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
