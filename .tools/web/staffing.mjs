// Both agents use the offline demo. Exercise a live console and the remote CLI against the same journal.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { openBrowser } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';
import { taskSteps, states } from './smoke/tasks.mjs';

const app = await prepare(({ env, stock }) => {
  env.SWITCH_DEMO = 'synthetic';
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
  claude: {auth: {mode: api-key, secret: 'env:SWITCH_DEMO'}}
  codex: {auth: {mode: api-key, secret: 'env:SWITCH_DEMO'}}
backends:
  local: {kind: docker, image: 'sacty-v2-demo:dev', network: none, workspace: task}
`;
});
let browser;
try {
  const { id } = app.cli('create', '-project', 'stock', '-mode', 'plan', '-title', '出庫超過時の残数を0にする');
  await app.launch();
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets: [app.token, app.adminToken] });
  const { ui } = browser;
  await ui.visit(app.origin + '/#key=' + app.token);
  await ui.language('ja');
  await taskSteps({ app, ui }).open(id);
  await ui.status(states.proposal);
  const plan = await app.detail(id);
  const role = plan.staffing.find((item) => item.stage === 'implement');
  assert.equal(role.choices.length, 2);
  await ui.click('担当を変更');
  await ui.choose('担当を替える工程', 'implement');
  await ui.see(['担当と送信先', 'Codex', 'Claude Code', '100万トークン']);
  await ui.screens('agent-choice', ['css', 'section[aria-label="担当を変更"]']);
  await ui.language('en');
  await ui.see(['Stage to change', 'Agent and destination', 'Apply to next run']);
  await ui.click('Apply to next run');
  await ui.until('担当を確定できません', async () =>
    (await app.detail(id)).task.preferences?.implement ? '' : 'pending',
  );
  const assigned = await app.detail(id);
  assert.equal(assigned.task.preferences.implement.provider, role.choices[1].provider);
  assert.deepEqual(assigned.task.brief, plan.task.brief);
  assert.deepEqual(assigned.cost, plan.cost);
  await ui.click('Change agent');
  await ui.choose('Stage to change', 'implement');
  await ui.see('Restore automatic selection');
  await ui.screens('agent-restore', ['css', 'section[aria-label="Change agent"]']);
  const restore = JSON.parse(
    execFileSync(
      'bin/sacty-v2',
      [
        '-server',
        app.origin,
        '-access-ref',
        'env:TEST_CLI_ACCESS',
        '-json',
        'reassign',
        id,
        '-stage',
        'implement',
        '-rev',
        String(assigned.task.revision),
        '-provider',
        'auto',
      ],
      { env: { PATH: process.env.PATH, TEST_CLI_ACCESS: app.token } },
    ),
  );
  assert.equal(restore.preferences, undefined);
  assert.equal(restore.revision, assigned.task.revision + 1);
  await ui.see('Review latest options');
  assert.equal((await app.detail(id)).history.filter((e) => e.kind === 'reassigned').length, 2);
  await ui.quiet();
  app.untouched();
  console.log(
    'The selected stage changed once. The CLI restored automatic selection. A stale form was not applied.',
  );
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
