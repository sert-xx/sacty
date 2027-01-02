import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError, createApi, userChanged, userChangedText } from '../src/lib/api';
import { read, setLanguage } from '../src/lib/locale';
import { projectLabel } from '../src/lib/projects';
import { authName, recipientNames, recipientNote } from '../src/lib/recipients';
import type { CatalogRecipient, ProjectChange, ProjectSettings, SettingsProposal } from '../src/lib/types';
import { ProjectSettingsEditor } from '../src/features/settings';
import { dateOf, fileHints, impactLabel, proposalLabel } from '../src/features/settings/model';
import { Confirmation, Current, Draft, ProposalFacts } from '../src/features/settings/parts';
import { describeSettingsFailure } from '../src/features/settings/requests';
import {
  draftProblem,
  initialSettings,
  reduceSettings,
  type SettingsState,
} from '../src/features/settings/state';

const token = 'test-operator-token-000000';
const url = 'https://github.com/example/project-context.git';
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」]/u;

const originalFetch = globalThis.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

beforeEach(() => {
  Object.defineProperty(globalThis, 'location', {
    value: new URL('http://127.0.0.1:8080/'),
    configurable: true,
  });
  setLanguage('en');
});

afterEach(() => {
  setLanguage('ja');
  globalThis.fetch = originalFetch;
  if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
});

function refuse(status: number, error: string, marked = true): void {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error }), {
      status,
      headers: { 'Content-Type': 'application/json', ...(marked ? { 'X-Sacty-Error': '1' } : {}) },
    });
}

async function rejected(work: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await work.then(
    () => '失敗するはずの要求が成功しました',
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof ApiError, String(error));
  return error;
}

test('英語のエラーには日本語を混ぜず、日本語への切り替えで原文を確認できる', async () => {
  const original = '現在の状態ではこの操作はできません';
  for (const status of [400, 401, 403, 404, 409, 413, 415, 503, 504]) {
    refuse(status, original);
    const error = await rejected(createApi(token).post('/api/tasks', {}));
    assert.equal(error.status, status);
    assert.ok(error.message.length > 0);
    const { message } = describeSettingsFailure(error, 'send');
    for (const shown of [error.message, message]) assert.doesNotMatch(shown, japanese);
    setLanguage('ja');
    assert.equal(read(error.text), original, '切り替えた後は原文だけに戻る');
    setLanguage('en');
  }
});

test('Git の認証エラーは英語で解決手順を表示する', async () => {
  const original =
    'プロジェクト stock の定義を読み取れません。https://github.com/example/project-context.git: 認証できません。運用設定の認証情報または SSH エージェントと、読取の権限を確認してください';
  refuse(503, original);
  const error = await rejected(createApi(token).get('/api/projects/stock'));
  assert.match(error.message, /Git authentication failed.*SSH agent.*read access/);
  assert.doesNotMatch(error.message, japanese);
  setLanguage('ja');
  assert.equal(read(error.text), original);
});

test('既存の Issue に作業環境が反映できないときは、取り消しに応じて英語で続行方法を区別する', async () => {
  for (const canceled of [true, false]) {
    const advice = canceled
      ? 'その依頼は取り消されているため、続けられません'
      : 'その依頼を続けるなら、作業環境の指定を外してください';
    refuse(
      409,
      'この Issue には、作業環境 node での実行に決まっていない依頼 123 が既にあり、指定した作業環境と実行先は反映されません。' +
        advice +
        '。指定した作業環境で進めるなら、Issue を指定せずに内容を書いて依頼してください',
    );
    const error = await rejected(createApi(token).get('/api/tasks'));
    assert.match(error.message, canceled ? /canceled task/ : /automatically to open it/);
    assert.doesNotMatch(error.message, japanese);
  }
});

test('英語でも、中継の応答と資格情報を含む説明は表示しない', async () => {
  for (const [body, marked] of [
    ['dial tcp 10.0.0.1:443', false],
    [`rejected ${token}`, true],
  ] as const) {
    refuse(503, body, marked);
    const { message, text } = await rejected(createApi(token).get('/api/tasks'));
    assert.equal(message, 'The server did not return a usable response. Check the history.');
    assert.equal(read(text), message);
  }
});

test('応答を確認できない送信は、英語でも処理済みの可能性を伝える', async () => {
  globalThis.fetch = () => Promise.reject(new TypeError('connect ECONNREFUSED 10.0.0.1'));
  const error = await rejected(createApi(token).post('/api/tasks', {}));
  assert.equal(error.status, 0);
  assert.match(error.message, /may already have been processed/);
  assert.doesNotMatch(error.message, /10\.0\.0\.1/);
});

test('利用者が替わった案内は、日本語の文を変えずに両方の言語で示せる', () => {
  assert.doesNotMatch(read(userChangedText), japanese);
  setLanguage('ja');
  assert.equal(read(userChangedText), userChanged);
});

test('AI の送信先とプロジェクト名を英語で示し、知らない値と表示名は変えない', () => {
  const codex: CatalogRecipient = { provider: 'codex', auth: 'subscription' };
  const claude: CatalogRecipient = { provider: 'claude', auth: 'bedrock' };
  assert.equal(recipientNames([codex, claude]), 'Codex (OpenAI, subscription), Claude Code (Amazon Bedrock)');
  assert.equal(recipientNote([codex]), 'AI requests go to Codex (OpenAI, subscription).');
  assert.match(recipientNote([codex, claude]), /may be sent to both\.$/);
  assert.equal(recipientNote([]), '');
  assert.equal(authName('constructor'), 'constructor');

  const checked = { at: 0, title: '在庫の管理' };
  assert.equal(projectLabel({ registered: { stock: { url, checked } } }, 'stock'), '在庫の管理 (stock)');
  setLanguage('ja');
  assert.equal(recipientNames([codex, claude]), 'Codex（OpenAI、定額契約）、Claude Code（Amazon Bedrock）');
});

const settings: ProjectSettings = {
  url,
  branch: 'main',
  commit: 'a'.repeat(40),
  digest: '1'.repeat(64),
  files: { project: 'version: 1\n' },
  history: [{ commit: 'e'.repeat(40), at: Date.UTC(2026, 0, 15, 12), title: 'Initial settings' }],
  proposals: [],
  unwritable: 'GitHub is unreachable',
  definition_fault: { code: 'invalid', message: 'Fix line 2' },
};
const change: ProjectChange = {
  url,
  branch: 'main',
  commit: 'a'.repeat(40),
  digest: '2'.repeat(64),
  title: 'Change settings',
  body: 'Reason',
  diff: '+version: 2\n',
  impacts: [{ kind: 'lost', target: 'web', message: 'No checks', needs: 'operator' }],
  preview: 'c'.repeat(64),
};

test('設定画面に、日本語の文言を残さない', () => {
  const proposal: SettingsProposal = {
    url: 'https://github.com/example/project-context/pull/7',
    state: 'open',
    digest: '2'.repeat(64),
    reference: 'c'.repeat(24),
    altered: {},
  };
  const state: SettingsState = {
    ...reduceSettings(initialSettings, { type: 'opened', project: 'stock', settings }),
    conflicts: ['project', 'repositories'],
  };
  const editor = (manage: boolean, registered = {}) =>
    createElement(ProjectSettingsEditor, {
      api: { get: () => Promise.reject(new Error()), post: () => Promise.reject(new Error()) },
      catalog: { manage, registered },
      project: 'local',
      onProject: () => {},
      onGuard: () => {},
      onGit: () => {},
    });
  const draft = (mode: 'files' | 'restore') =>
    createElement(Draft, { id: 'draft', settings, state: { ...state, mode }, dispatch: () => {} });
  const views = {
    閉じている: editor(false),
    登録なし: editor(true),
    選択: editor(true, { stock: { url } }),
    今の設定: createElement(Current, { settings }),
    原文: draft('files'),
    以前の版: draft('restore'),
    提案: createElement(ProposalFacts, { proposal, destination: url }),
    // 差分の部品は規約の画面と共用なので、ここでは全文の側を確かめる。
    全文: createElement(Confirmation, {
      change: { ...change, diff: undefined, concealed: { message: 'Hidden', files: { project: 'a' } } },
      restoring: true,
    }),
    提案不可: createElement(Confirmation, {
      change: { ...change, diff: undefined, preview: undefined, impacts: [] },
      restoring: false,
    }),
  };
  for (const [name, view] of Object.entries(views)) {
    const html = renderToStaticMarkup(view);
    assert.equal(japanese.exec(html)?.[0], undefined, `${name}: ${html}`);
  }
});

test('設定の案内と失敗は、文の間を空けた英語になり、判定は言語で変わらない', () => {
  const opened = reduceSettings(initialSettings, { type: 'opened', project: 'stock', settings });
  assert.equal(draftProblem(opened), 'The files have no changes.');
  const moved = reduceSettings(opened, { type: 'reread', settings: { ...settings, url: `${url}.other` } });
  assert.match(read(moved.notice), /opened these settings\. The current settings/);

  const failure = (status: number) => Object.assign(new Error('Not allowed.'), { status });
  const denied = describeSettingsFailure(failure(403), 'check');
  assert.deepEqual(denied, { kind: 'denied', message: 'Not allowed. Enter the admin token again.' });
  assert.deepEqual(describeSettingsFailure(failure(409), 'send'), { kind: 'stale', message: 'Not allowed.' });
  assert.equal(describeSettingsFailure(new TypeError('secret'), 'send').kind, 'unknown');
});

test('固定の表も、読んだ時点の言語で返す', () => {
  const labels = () => [
    fileHints.project,
    proposalLabel('open').label,
    proposalLabel('constructor').label,
    impactLabel({ kind: 'lost', message: '' }),
    dateOf(Date.UTC(2026, 0, 15, 12)),
  ];
  assert.deepEqual(labels().slice(1), ['Proposed', 'Status unknown', 'No longer available', 'Jan 15, 2026']);
  assert.doesNotMatch(labels().join(''), japanese);
  setLanguage('ja');
  assert.deepEqual(labels().slice(1), ['提案中', '状態を確認できません', '使えなくなる', '2026/1/15']);
});
