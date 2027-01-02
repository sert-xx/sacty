// Production console and CLI. The only tracker is a loopback fixture.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { openBrowser } from './smoke/browser.mjs';
import { prepare } from './smoke/setup.mjs';

const title = '出庫超過時の残数を0にする';
const issue = {
  id: '126',
  key: 'INV-26',
  fields: {
    summary: title,
    description: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '在庫表示を確認してください。' }] }],
    },
    reporter: { accountId: 'a-reviewer' },
    updated: '2026-12-01T00:01:02Z',
    labels: ['triage'],
  },
};
const requests = [];
const parent = {
  id: '42',
  status: 'current',
  spaceId: '9',
  title: '在庫の使い方',
  body: { storage: { value: '<p>案内一覧</p>' } },
  version: { number: 3 },
};
const children = [];
const tracker = createServer((req, res) => {
  const path = req.url?.split('?')[0].replace('/rest/api/3', '');
  requests.push([req.method, path]);
  if (path.startsWith('/wiki/api/v2/pages')) {
    if (req.method === 'POST' && path === '/wiki/api/v2/pages') {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (part) => {
        raw += part;
      });
      req.on('end', () => {
        const page = JSON.parse(raw);
        children.push(page);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: '43' }));
      });
    } else {
      const page = path.endsWith('/42')
        ? parent
        : { id: '43', ...children[0], version: { number: 1 }, body: { storage: children[0]?.body } };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(page));
    }
    return;
  }
  const data =
    path === '/search/jql'
      ? { issues: [issue], isLast: true }
      : path === '/issue/126/comment'
        ? { comments: [], startAt: 0, total: 0 }
        : issue;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
});
tracker.listen(0, '127.0.0.1');
await once(tracker, 'listening');
const { port } = tracker.address();
const app = await prepare(({ env, stock }) => {
  env.DEMO_API_KEY = 'synthetic';
  env.SAMPLE_JIRA = 'synthetic-ticket';
  return `version: 1
defaults: {backend: local, timeout_seconds: 60}
projects:
  stock:
    path: "${stock}"
    branch: main
    checks: [[node, --test]]
    source_paths: [src, test]
    allowed_paths: [src/stock.mjs]
confluence:
  sample-wiki:
    url: http://127.0.0.1:${port}
    projects: [stock]
    email: demo@example.invalid
    token: env:SAMPLE_JIRA
    link_write: true
jira:
  local:
    url: http://127.0.0.1:${port}
    edition: cloud
    projects: [stock]
    spaces: [INV]
    email: demo@example.invalid
    token: env:SAMPLE_JIRA
providers:
  claude: {auth: {mode: api-key, secret: 'env:DEMO_API_KEY'}}
  codex: {auth: {mode: api-key, secret: 'env:DEMO_API_KEY'}}
backends:
  local: {kind: docker, image: 'sacty-v2-demo:dev', network: none}
`;
});
let browser;
try {
  await app.launch();
  browser = await openBrowser({ origin: app.origin, out: app.screens, secrets: [app.token, app.adminToken] });
  const { ui } = browser;
  await ui.visit(app.origin + '/#key=' + app.token);
  await ui.language('ja');
  await ui.click('自動受付の管理');
  await ui.fill('依頼のタイトル', title);
  await ui.fill('毎回の依頼内容', '在庫表示を確認してください。');
  await ui.choose('作業の種類', 'plan');
  await ui.choose('繰り返し', 'monthly');
  await ui.choose('日にち', 'last');
  await ui.fill('タイムゾーン', 'Asia/Tokyo');
  await ui.click('プレビュー');
  await ui.see('次の3回');
  await ui.screens('calendar', ['button', 'プレビュー']);
  await ui.click('この条件で有効化');
  await ui.see('初回の確認待ち');
  await ui.unfold('履歴と操作');
  await ui.click('休止');
  await ui.see('休止中');
  await ui.click('再開');
  await ui.see('今すぐ1回試す');
  await ui.click('今すぐ1回試す');
  await ui.see('直近の依頼を開く');
  await ui.escape();
  await ui.language('en');
  await ui.click('Manage intake');
  await ui.unfold('History & controls');
  await ui.see(['Open latest request', 'Run once now']);
  await ui.screens('scheduled-en');
  await ui.escape();
  await ui.language('ja');
  await ui.click('自動受付の管理');
  await ui.choose('開始方法', 'jira');
  await ui.fill('Jira プロジェクトキー', 'INV');
  await ui.fill('信頼する報告者の ID', 'a-reviewer');
  await ui.fill('管理用トークン', app.adminToken);
  await ui.click('プレビュー');
  await ui.see(['現在の該当件数', 'INV-26', '過去分 0 件']);
  await ui.screens('preview', ['button', 'プレビュー']);
  await ui.click('この条件で有効化 · 過去分 0 件');
  await ui.see('local · INV');
  await ui.escape();
  await ui.choose('依頼の種類', 'ticket');
  await ui.fill('キーまたはチケットの URL', 'INV-26');
  await ui.screens('ticket');
  await ui.click('チケットから取り込む');
  await ui.see(['INV-26', '報告者', 'Jira への結果通知なし']);
  await ui.screens('imported');
  assert.equal(app.tasks().length, 2);
  const inbox = app.cli('inbox');
  assert.equal(inbox.rules.length, 2);
  assert.equal(inbox.rules.find((r) => r.subscription.kind === 'schedule').subscription.calendar.day, 'last');
  assert.equal(inbox.rules.find((r) => r.subscription.kind === 'jira').following.length, 0);
  assert.equal(requests.filter(([method, path]) => method === 'POST' && path !== '/search/jql').length, 0);
  // Keep the local tracker's event loop running while a second client imports the ticket.
  const { stdout } = await promisify(execFile)(
    'bin/sacty-v2',
    [
      '-server',
      app.origin,
      '-access-ref',
      'env:TEST_CLI_ACCESS',
      '-json',
      'jira',
      '-site',
      'local',
      '-project',
      'stock',
      '-ticket',
      'INV-26',
    ],
    { env: { PATH: process.env.PATH, TEST_CLI_ACCESS: app.token } },
  );
  assert.equal(JSON.parse(stdout).task.origin.ticket.id, '126');
  assert.equal(app.tasks().length, 2);
  await ui.click('新しい依頼');
  const base = 'http://127.0.0.1:' + port;
  const examplePull = 'https://github.com/example/stock/pull/7';
  const exampleTicket = base + '/browse/INV-26';
  const links = examplePull + ' と ' + exampleTicket + ' を比較してください';
  const linkReads = () =>
    requests.filter(
      ([method, path]) => method === 'GET' && (path.includes('INV-26') || path.startsWith('/wiki/')),
    ).length;
  const beforeHints = linkReads();
  await ui.fill('何を実現したいですか', links);
  await ui.see(['PR レビューにする', 'チケットから取り込む']);
  assert.equal((await ui.field('依頼の種類')).value, 'ask');
  await ui.click('PR レビューにする');
  await ui.holds('PR の URL', examplePull);
  await ui.click('元の依頼に戻る');
  await ui.holds('何を実現したいですか', links);
  await ui.click('チケットから取り込む');
  await ui.holds('キーまたはチケットの URL', exampleTicket);
  await ui.click('元の依頼に戻る');
  await ui.holds('何を実現したいですか', links);
  assert.equal(linkReads(), beforeHints);
  assert.equal(app.tasks().length, 2);
  const request =
    base +
    '/browse/INV-26 を参照し ' +
    base +
    '/wiki/spaces/INV/pages/42 このページ配下に出庫の案内を作成してください。';
  await ui.fill('何を実現したいですか', request);
  await ui.see(['外部サービスの更新を許可する', 'sample-wiki · 参照のみ', 'local · 参照のみ']);
  await ui.toggle('Confluence · sample-wiki');
  await ui.see('sample-wiki · 作成・変更可');
  await ui.choose('依頼の種類', 'research');
  await ui.see('sample-wiki · 参照のみ');
  await ui.choose('依頼の種類', 'ask');
  await ui.see('sample-wiki · 参照のみ');
  await ui.toggle('Confluence · sample-wiki');
  await ui.fill('何を実現したいですか', exampleTicket);
  await ui.gone('sample-wiki · 作成・変更可');
  await ui.fill('何を実現したいですか', request);
  await ui.see('sample-wiki · 参照のみ');
  await ui.toggle('Confluence · sample-wiki');
  await ui.screens('services');
  await ui.click('依頼する');
  await ui.see(['sample-wiki · 子ページ作成 · 42 · 反映済み', 'local · 参照のみ'], undefined, 90000);
  await ui.unfold('sample-wiki · 子ページ作成 · 42 · 反映済み');
  await ui.see(['反映先を開く', '出庫時の確認']);
  assert.equal(children.length, 1);
  assert.equal(children[0].parentId, parent.id);
  assert.equal(children[0].body.value, '<p>' + title + '</p>');
  assert.deepEqual(
    requests.filter(([method, path]) => method !== 'GET' && path !== '/search/jql'),
    [['POST', '/wiki/api/v2/pages']],
  );
  // Saving a schedule must use the current text. Editing it invalidates the preview.
  await ui.click('新しい依頼');
  const daily = '毎日の在庫の変化を調べる';
  await ui.fill('何を実現したいですか', daily);
  await ui.choose('依頼の種類', 'research');
  await ui.toggle('繰り返す');
  await ui.click('プレビュー');
  await ui.see('予定を保存');
  await ui.fill('何を実現したいですか', daily + '。倉庫別に。');
  await ui.absent('button', '予定を保存');
  await ui.click('プレビュー');
  await ui.see('次の3回');
  await ui.click('予定を保存');
  await ui.see('受付の設定を確認しました。');
  const active = app
    .cli('inbox')
    .rules.map((r) => r.subscription)
    .find((s) => s.request?.startsWith(daily));
  assert.equal(active.request, daily + '。倉庫別に。');
  assert.equal(active.mode, 'research');
  await ui.click('プロジェクト');
  await ui.dialog('プロジェクト');
  await ui.click('自動受付の管理');
  await ui.see(daily, '[role=dialog]');
  await ui.escape();
  await ui.holds('何を実現したいですか', daily + '。倉庫別に。');
  await ui.quiet();
  app.untouched();
  console.log(
    'Schedules, project settings, ticket intake, CLI deduplication and one authorized child page passed.',
  );
} catch (error) {
  await browser?.ui.capture('failure').catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await app.close();
  tracker.closeAllConnections();
  tracker.close();
  console.log('Journal and screenshots:', app.out);
}
