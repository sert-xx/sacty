// A Git registration, the production CLI, control service and Docker runtime. All remotes are synthetic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { openBrowser } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';

const title = '出庫超過時の残数を0にする';
const url = 'https://git.invalid/example/guide.git';
const code = 'https://git.invalid/example/stock.git';

function saveRegistration(git, registry) {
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
}
function registration({ out, bin, git, env, stock }) {
  const home = join(out, 'home');
  mkdirSync(home);
  const web = 'https://git.invalid/example/web.git';
  const specs = 'https://git.invalid/example/contracts.git';
  const registry = join(out, 'context');
  const webDir = join(out, 'web');
  const specDir = join(out, 'spec');
  for (const dir of [webDir, specDir])
    git('clone', '-q', '--template=', '--no-local', '--branch', 'main', stock, dir);
  git('init', '--quiet', '--initial-branch=main', '--template=', registry);
  git('-C', registry, 'config', 'uploadpack.allowFilter', 'true');
  writeFileSync(
    join(registry, 'sacty.project.yaml'),
    'version: 1\nname: stock\ncontext: {format: sacty-v1, path: .}\nbase_environment: base\n',
  );
  writeFileSync(join(registry, 'rules.md'), '出庫後の残数の下限は0です。');
  writeFileSync(
    join(registry, 'repositories.yaml'),
    `repositories:
  api: {repository: "${code}",branch: main,environments: [node],allowed_paths: [src/stock.mjs]}
  web: {repository: "${web}",branch: main,environments: [node],allowed_paths: [src/stock.mjs]}
  spec: {repository: "${specs}",branch: main,environments: [not-installed]}
combinations:
  stock: {targets: [api, web], environment: pair, checks: [[node, web/pair.mjs]]}
  mobile: {targets: [api, web], environment: missing, checks: [[node, web/mobile.mjs]], required: false}
`,
  );
  git('-C', registry, 'add', '--', 'sacty.project.yaml', 'repositories.yaml', 'rules.md');
  saveRegistration(git, registry);
  writeFileSync(
    join(webDir, 'pair.mjs'),
    `import {remaining as a} from '../api/src/stock.mjs';
import {remaining as b} from './src/stock.mjs';
import assert from 'node:assert/strict';
assert.equal(a(1,3),0);
assert.equal(b(1,3),0);
assert.equal(a(7,2),5);
assert.equal(b(7,2),5);
console.log('checked both versions');
`,
  );
  git('-C', webDir, 'add', '--', 'pair.mjs');
  saveRegistration(git, webDir);
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh
export GIT_ALLOW_PROTOCOL=file
exec '${real}' -c 'url.file://${registry}.insteadOf=${url}' "$@"
`,
    { mode: 0o700 },
  );
  Object.assign(env, {
    HOME: home,
    DOCKER_CONFIG: env.DOCKER_CONFIG || join(homedir(), '.docker'),
    DEMO_API_KEY: 'synthetic',
    SACTY_PROJECTS_JSON: JSON.stringify({ shop: url }),
  });
  return `version: 1
defaults: {backend: local, concurrency: 3, timeout_seconds: 80}
providers:
  claude: {auth: {mode: api-key, secret: 'env:DEMO_API_KEY'}}
  codex: {auth: {mode: api-key, secret: 'env:DEMO_API_KEY'}}
backends: {local: {kind: docker, image: 'sacty-v2-demo:dev', network: none, workspace: task}}
environments:
  base: {image: 'sacty-v2-demo:dev'}
  node: {image: 'sacty-v2-demo:dev', checks: [[node, --test]]}
  pair: {image: 'sacty-v2-demo:dev', selectable_checks: [[node, web/pair.mjs]]}
git_access:
  repositories: ["${url}","${code}","${web}","${specs}"]
  checkouts: {"${code}": "${stock}", "${web}":"${webDir}", "${specs}":"${specDir}"}
`;
}
const app = await prepare(registration);
let browser;
try {
  await app.launch();
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets: [app.token, app.adminToken] });
  const { ui } = browser;
  await ui.visit(app.origin + '/#key=' + app.token);
  await ui.language('ja');
  await ui.choose('プロジェクト', 'shop');
  await ui.fill('何を実現したいですか', 'APIと画面を合わせて修正する。仕様は参照のみ。');
  // Changing the repository invalidates the preview, not the date the person entered.
  await ui.toggle('繰り返す');
  await ui.choose('繰り返し', 'monthly');
  await ui.choose('日にち', '15');
  await ui.fill('開始時刻', '18:00');
  await ui.click('プレビュー');
  await ui.see('予定を保存');
  await ui.choose('リポジトリ（作業対象）', 'api');
  await ui.absent('button', '予定を保存');
  assert.equal((await ui.field('繰り返し')).value, 'monthly');
  assert.equal((await ui.field('日にち')).value, '15');
  await ui.holds('開始時刻', '18:00');
  // A read-only repository needs a replacement when switching to development.
  await ui.choose('リポジトリ（作業対象）', 'spec');
  await ui.choose('依頼の種類', 'plan');
  await ui.see('上の欄で使えなくなった条件を選び直してください。');
  await ui.absent('button', ['プレビュー', '予定を保存']);
  await ui.choose('リポジトリ（作業対象）', 'api');
  assert.equal((await ui.field('繰り返し')).value, 'monthly');
  assert.equal((await ui.field('日にち')).value, '15');
  await ui.holds('開始時刻', '18:00');
  await ui.choose('依頼の種類', 'ask');
  await ui.choose('リポジトリ（作業対象）', '');
  await ui.toggle('今回のみ');
  await ui.unfold('タイトル・受け入れ条件');
  await ui.fill('タイトル（任意）', title);
  await ui.click('リポジトリを追加');
  await ui.click('変更', '[aria-label="api"]');
  await ui.click('変更', '[aria-label="web"]');
  await ui.click('参照のみ', '[aria-label="spec"]');
  await ui.clickOn('input[name="after-web-api"]');
  await ui.see(['組み合わせ検証', 'stock', 'mobile']);
  await ui.screens('bundle-request', ['button', '調査と提案を依頼']);
  await ui.click('調査と提案を依頼');
  await ui.see('全体の提案を承認して着手', undefined, 180000);
  const id = await ui.task();
  const plan = await app.detail(id);
  assert.equal(plan.coordination.targets.length, 3);
  assert.equal(plan.coordination.targets.find((t) => t.target === 'spec').state, 'delivered');
  assert.equal(plan.coordination.targets.find((t) => t.target === 'web').after[0], 'api');
  assert.equal(app.tasks().length, 1);
  // A second client changes the plan revision without leaving the proposal state.
  // An unfinished edit must not be submitted under the new revision.
  const original = (await ui.field('契約の変更')).value;
  await ui.fill('契約の変更', '前の版だけのメモ');
  const role = plan.staffing.find((item) => item.choices.length > 1);
  assert.ok(role);
  const next = app.cli(
    'reassign',
    id,
    '-rev',
    String(plan.task.revision),
    '-stage',
    role.stage,
    '-provider',
    role.choices[1].provider,
  );
  assert.equal(next.state, 'proposal');
  assert.equal(next.revision, plan.task.revision + 1);
  await ui.holds('契約の変更', original);

  await ui.fill('契約の変更', 'API と表示の残数の下限を 0 にします');
  await ui.fill('互換性と途中状態', '既存の戻り値の型を保ちます');
  await ui.fill('適用手順と切り戻し', 'API を先に適用し、必要なら逆順に戻します');
  await ui.clickOn('form details:first-of-type > summary');
  await ui.fill('api · 目的', 'API で負数を返さず、ゼロを保つ');
  await ui.screens('bundle-proposal', ['button', '全体の提案を承認して着手']);
  // Reading a repository proposal should survive a new parent revision.
  const reading = '[role="tabpanel"]:not([hidden]) section:first-of-type > details';
  await ui.clickOn(reading + ' > summary');
  assert.equal(await ui.count(reading + '[open]'), 1);
  await ui.click('全体の提案を承認して着手');
  await ui.see('承認した提案');
  assert.equal(await ui.count(reading + '[open]'), 1, '進捗の更新で対象の提案が閉じました');
  // Each unchanged repository already fails its overdraft assertion. Confirm the
  // pre-existing failures explicitly, then keep the successful candidate intact.
  for (const name of ['api', 'web']) {
    const target = plan.coordination.targets.find((t) => t.target === name);
    await ui.until(
      '変更前の検証で停止しません',
      async () => {
        const { task } = await app.detail(target.id);
        if (task.state !== 'blocked') return task.state;
        assert.equal(task.problem?.code, 'environment');
        assert.match(task.problem.message, /変更前/);
        return '';
      },
      120000,
    );
    await ui.click(name + ' · 詳細');
    await ui.see('この工程を再試行', '#footer');
    await ui.click('この工程を再試行', '#footer');
    await ui.until(
      '再試行の反映待ち',
      async () => ((await app.detail(target.id)).task.state === 'blocked' ? 'blocked' : ''),
      30000,
    );
    await ui.click('全体の依頼を開く');
    await ui.see('対象別の状況');
  }
  await ui.unfold('承認した提案');
  await ui.focused('承認した提案');
  await ui.until(
    '組み合わせを検証できません',
    async () => {
      const data = await app.detail(id);
      const result = data.coordination.tests.find((t) => t.name === 'stock');
      if (result.status === 'pass') {
        assert.match(result.last.checks[0].output, /checked both versions/);
        assert.equal(data.coordination.verified, true);
        assert.equal(
          data.coordination.targets.find((t) => t.target === 'api').proposal.goal,
          'API で負数を返さず、ゼロを保つ',
        );
        assert.equal(data.coordination.targets.find((t) => t.target === 'spec').changed, undefined);
        return '';
      }
      return JSON.stringify([
        result.status,
        data.coordination.targets.map((t) => [t.target, t.state, t.problem]),
        data.task.bundle.issue,
      ]);
    },
    240000,
  );
  await ui.see(['未確認', '合格']);
  assert.equal(await ui.run('unfolded'), true, '組み合わせ検証の間に提案が閉じました');
  await ui.focused('承認した提案');
  await ui.language('en');
  await ui.see(['Combined checks', 'Unverified', 'Rollout order']);
  await ui.screens('bundle-verified', ['button', 'api · Details']);
  await ui.click('api · Details');
  await ui.see('Open parent task');
  await ui.click('Open parent task');
  await ui.see('Progress by repository');
  assert.equal(await ui.task(), id);
  await ui.quiet();
  console.log('The console kept one parent, honored the dependency and verified both Docker workspaces.');
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await app.close();
  console.log('Journal and screenshots:', app.out);
}
