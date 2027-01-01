// A Git registration, the production CLI, control service and Docker runtime. All remotes are synthetic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { openBrowser } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';
import { states, taskSteps } from './smoke/tasks.mjs';

const title = '出庫超過時の残数を0にする';
const url = 'https://git.invalid/example/guide.git';
const code = 'https://git.invalid/example/stock.git';

function registration({ out, bin, git, env, stock }) {
  const home = join(out, 'home');
  mkdirSync(home);
  const registry = join(out, 'project');
  git('init', '--quiet', '--initial-branch=main', '--template=', registry);
  git('-C', registry, 'config', 'uploadpack.allowFilter', 'true');
  writeFileSync(
    join(registry, 'sacty.project.yaml'),
    'version: 1\nname: 在庫の表示\ncontext: {format: sacty-v1, path: .}\nbase_environment: stock-base\n',
  );
  writeFileSync(join(registry, 'rules.md'), '残数の下限を画面と同じにする。');
  writeFileSync(
    join(registry, 'repositories.yaml'),
    `repositories:
  inventory:
    repository: "${code}"
    branch: main
    environments: [node-trial]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
  guide:
    repository: "${url}"
    branch: main
    environments: [retired]
`,
  );
  git('-C', registry, 'add', '--', 'sacty.project.yaml', 'repositories.yaml', 'rules.md');
  git(
    '-C',
    registry,
    '-c',
    'user.name=Demo',
    '-c',
    'user.email=demo@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '--quiet',
    '-m',
    'Synthetic project registration',
  );
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const wrap = `#!/bin/sh
export GIT_ALLOW_PROTOCOL=file
exec '${real}' -c 'url.file://${registry}.insteadOf=${url}' "$@"
`;
  writeFileSync(join(bin, 'git'), wrap, { mode: 0o700 });
  const dockerConfig = env.DOCKER_CONFIG || join(homedir(), '.docker');
  const local = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
    encoding: 'utf8',
  });
  assert.match(local, /^unix:\/\/\//);
  Object.assign(env, {
    HOME: home,
    DOCKER_CONFIG: dockerConfig,
    DEMO_API_KEY: 'synthetic',
    SACTY_PROJECTS_JSON: JSON.stringify({ shop: url }),
  });
  return `version: 1
defaults: {backend: local, timeout_seconds: 60}
providers: {codex: {auth: {mode: api-key, secret: 'env:DEMO_API_KEY'}}}
backends: {local: {kind: docker, image: 'sacty-v2-demo:dev', network: none}}
environments:
  stock-base: {image: 'sacty-v2-demo:dev'}
  node-trial: {image: 'sacty-v2-demo:dev', checks: [[node, --test]]}
git_access:
  repositories: ["${url}","${code}"]
  checkouts: {"${code}": "${stock}"}
`;
}

const app = await prepare(registration);
let browser;
try {
  app.cli('create', '-project', 'shop', '-title', title, '-mode', 'ask');
  const [first] = app.tasks();
  assert.ok(first?.id);
  await app.launch();
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets: [app.token, app.adminToken] });
  const { ui } = browser;
  const steps = taskSteps({ app, ui });
  await ui.visit(app.origin + '/');
  await ui.until('接続の欄が出ません', async () => ((await ui.count('#connect')) ? '' : 'loading'));
  await ui.language('ja');
  await ui.visit(app.origin + '/#key=' + app.token);
  await steps.open(first.id);
  await ui.see('作業対象と環境を選ぶ', undefined, 90000);
  const { task: proposal, develop } = await app.detail(first.id);
  assert.equal(develop, 'plan');
  assert.equal(proposal.notes_only, true);
  const args = ['develop', first.id, '-rev', String(proposal.revision), '-target', 'inventory'];
  const show = app.cli(...args);
  assert.equal(show.kind, 'preview');
  assert.equal(show.reread, true);
  assert.deepEqual(show.conditions.checks, ['node --test']);
  await ui.click('作業対象と環境を選ぶ');
  await ui.see(['inventory', 'guide']);
  await ui.choose('作業環境', 'node-trial');
  await ui.click('作業条件を確認');
  await ui.see(['コードを調べて再提案', 'src/stock.mjs', 'node --test']);
  await ui.screens('work-conditions', ['css', '[role=group][aria-label="開発の条件"]']);
  await ui.language('en');
  await ui.see(['Read code and revise plan', 'Review the patch here']);
  await ui.screens('work-conditions-en', ['css', '[role=group][aria-label="Working conditions"]']);
  await ui.language('ja');
  await ui.click('コードを調べて再提案');
  await ui.status(states.proposal);
  await ui.see(['作業条件を再確認', '残数の下限を 0 にする']);
  const { task: revised } = await app.detail(first.id);
  assert.equal(revised.input.target, 'inventory');
  assert.equal(revised.outputs.length, 2);
  assert.equal(revised.candidate, undefined);
  await steps.act('提案を承認');
  await steps.submit('提案を承認');
  // The stock fixture already fails its overdraft assertion before the change.
  await ui.status(states.blocked);
  const { task: stopped } = await app.detail(first.id);
  assert.equal(stopped.problem?.code, 'environment');
  assert.equal(stopped.candidate, undefined);
  assert.match(stopped.problem.message, /変更前/);
  await ui.click('この工程を再試行', '#footer');
  await ui.status(states.ready);
  await steps.accept();
  const remaining = await steps.savePatch('same-task-patch');
  assert.equal(remaining(2, 5), 0);
  assert.equal(remaining(5, 2), 3);
  assert.equal(await ui.task(), first.id);
  assert.equal(app.tasks().length, 1);
  await ui.quiet();
  app.untouched();
  console.log('PASS · one consultation, code review, approval, verified patch and fresh checkout');
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
