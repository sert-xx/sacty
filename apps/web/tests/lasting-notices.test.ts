// 画面に残した案内が、言語を替えた後も読めること。そのために、送信、入力、次の操作の判定が変わらないこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { resultOf, resultText } from '@/features/actions/labels';
import { failureNotice, formNotes, messageOf, sendDirection } from '@/features/actions/request';
import { UnsentStore } from '@/features/actions/unsent';
import { earlierPullText } from '@/features/contexts/model';
import { describeFailure, noticeText } from '@/features/contexts/requests';
import { describeSettingsFailure, proposeChange, type SettingsApi } from '@/features/settings/requests';
import {
  draftFault,
  editOf,
  initialSettings,
  reduceSettings,
  type SettingsAction,
  type SettingsState,
} from '@/features/settings/state';
import { type Api, ApiError } from '@/lib/api';
import { read, setLanguage, text } from '@/lib/locale';
import type { ProjectChange, ProjectSettings } from '@/lib/types';

afterEach(() => setLanguage('ja'));

function inEnglish<T>(work: () => T): T {
  setLanguage('en');
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/** 残した案内を、日本語、英語の順に読む。日本語に戻したら元の文になることも確かめる。 */
function bothOf(show: () => string): [ja: string, en: string] {
  const ja = show();
  const en = inEnglish(show);
  assert.equal(show(), ja);
  return [ja, en];
}

const admin = 'synthetic-operator-token-for-test';
const original = '現在の版と違います';
const explained = `Check the latest state. Message from Sacty: “${original}”.`;
/** サーバーが理由を説明した失敗。英語では、状態の案内に原文を添える。 */
const refusal = (status: number) => new ApiError(status, text(original, explained));
const lost = () =>
  new ApiError(0, text('応答を確認できませんでした。', 'The response could not be confirmed.'));
const unused = () => assert.fail('使わない通信');

const url = 'https://github.com/example/project-context.git';
const settingsWith = (change: Partial<ProjectSettings> = {}): ProjectSettings => ({
  url,
  branch: 'main',
  commit: 'a'.repeat(40),
  digest: '1'.repeat(64),
  files: { project: 'version: 1\n' },
  history: [],
  proposals: [],
  ...change,
});
const proposed: ProjectChange = {
  url,
  branch: 'main',
  commit: 'a'.repeat(40),
  digest: '2'.repeat(64),
  title: '設定の変更',
  body: '理由: 検証を加える',
  diff: '-version: 1\n+version: 2\n',
  impacts: [],
  preview: 'c'.repeat(64),
};

const play = (state: SettingsState, ...actions: SettingsAction[]) => actions.reduce(reduceSettings, state);
const opened = () => play(initialSettings, { type: 'opened', project: 'stock', settings: settingsWith() });
const edited = () =>
  play(
    opened(),
    { type: 'text', file: 'project', text: 'version: 2\n' },
    { type: 'reason', reason: '検証を加える' },
  );

function confirm(state: SettingsState): SettingsState {
  const edit = editOf(state);
  assert.ok(edit);
  return play(state, { type: 'checked', edit, change: proposed });
}

test('残した失敗は、替えた後の言語で読め、サーバーの原文を保つ', () => {
  const rules = describeFailure(refusal(409), 'check');
  assert.deepEqual(
    bothOf(() => noticeText(rules)),
    [`${original}。`, explained],
  );
  const settings = describeSettingsFailure(refusal(403), 'check');
  assert.deepEqual(
    bothOf(() => noticeText(settings)),
    [`${original}。管理トークンを入力し直してください。`, `${explained} Enter the admin token again.`],
  );
  const action = { cause: refusal(409), kept: false };
  assert.deepEqual(
    bothOf(() => formNotes(action, false, false, true).join('\n')),
    [`${original}。最新の状態を確認してください。`, `${explained} Check the latest status.`],
  );
  assert.deepEqual(failureNotice(refusal(400), true), text(original, explained));

  // 英語の画面で失敗した後に日本語へ替えても、英語の案内を残さない。
  const failed = inEnglish(() => describeSettingsFailure(refusal(409), 'send'));
  assert.equal(failed.message, `${original}。`);
  assert.equal(noticeText(''), '');
});

test('対訳のない説明は原文のまま使い、応答を確認できない例外の文面は、どちらの言語でも出さない', () => {
  const server = Object.assign(new Error('枝に別の変更があります'), { status: 503 });
  const [ja, en] = bothOf(() => describeSettingsFailure(server, 'send').message);
  assert.match(ja, /^枝に別の変更があります。提案の結果を確認できませんでした/);
  assert.match(en, /^枝に別の変更があります。 The result .* A PR may already exist\./);
  assert.deepEqual(messageOf(server), text(server.message, server.message));

  const inner = new TypeError(`invalid header ${admin}`);
  const shown = [
    ...bothOf(() => describeFailure(inner, 'save').message),
    ...bothOf(() => describeSettingsFailure(inner, 'send').message),
    ...bothOf(() => describeSettingsFailure(inner, 'check').message),
    ...bothOf(() => read(failureNotice(inner, true))),
    ...bothOf(() => read(failureNotice(inner, false))),
  ];
  for (const message of shown) {
    assert.notEqual(message, '');
    assert.ok(!message.includes(admin), message);
  }
  const fallback = text('パッチを取得できませんでした。', 'Could not get the patch.');
  assert.equal(messageOf(undefined, fallback), fallback);
});

test('失敗の種類と次の操作の判定は、言語で変わらない', () => {
  const judge = () =>
    [403, 409, 412, 400, 503, 0].map((status) => {
      const { denied, stale } = describeFailure(refusal(status), 'save');
      const kinds = (['check', 'send'] as const).map(
        (phase) => describeSettingsFailure(refusal(status), phase).kind,
      );
      return [status, denied, stale, ...kinds];
    });
  assert.deepEqual(inEnglish(judge), judge());
});

test('設定の案内は言語に従い、未確認の送信、入力、Git の URL を変えない', () => {
  const other = settingsWith({ url: 'https://github.com/example/other.git' });
  const back = play(confirm(edited()), { type: 'uncertain' }, { type: 'back' });
  assert.match(bothOf(() => read(back.notice))[1], /still unconfirmed\. Reload the latest settings/);
  assert.ok(back.sent);

  const moved = play(back, { type: 'reread', settings: other });
  const before = structuredClone(moved);
  const [ja, en] = bothOf(() => read(moved.notice));
  assert.ok(ja.includes(`前の Git（${url}）`), ja);
  assert.match(ja, /確かめてください。登録先の Git が、開いたときと違います。入力は前の Git/);
  assert.ok(en.includes(`(${url})`), en);
  assert.match(en, /on GitHub\. The registered Git .* these settings\. Your input is based/);
  assert.deepEqual(moved, before);
  assert.equal(moved.texts.project, 'version: 2\n');
});

test('次の段階へ進むか取り消したら、前の案内を残さない', () => {
  const reread = play(edited(), { type: 'reread', settings: settingsWith() });
  assert.deepEqual(
    bothOf(() => read(reread.notice)),
    [
      '最新の設定を読み直しました。入力は残しています。',
      'The latest settings were reloaded. Your input was kept.',
    ],
  );
  assert.equal(confirm(reread).notice, '');
  assert.equal(play(reread, { type: 'revert' }).notice, '');
});

test('送る前の誤りと操作の結果も言語に従い、ファイル名と依頼の題名は変えない', () => {
  assert.deepEqual(
    bothOf(() => read(draftFault(opened()))),
    ['原文に変更がありません。', 'The files have no changes.'],
  );
  const blank = draftFault(play(edited(), { type: 'text', file: 'project', text: ' ' }));
  for (const message of bothOf(() => read(blank))) assert.match(message, /^sacty\.project\.yaml /);
  assert.equal(draftFault(edited()), '');

  assert.deepEqual(resultText('accept'), text('差分を承認しました', 'Changes approved'));
  assert.deepEqual(
    resultOf('残数の表示を直す', resultText('accept')),
    text('残数の表示を直す　差分を承認しました', '残数の表示を直す: Changes approved'),
  );
  const closed = earlierPullText({ policy: 'pull_request', pull: 'closed' });
  assert.match(bothOf(() => read(closed))[1], /closed without being merged/);
  assert.equal(earlierPullText({ policy: 'direct' }), '');
});

test('言語を替えて案内を読み直しても、送信を増やさず、残した入力を変えない', async () => {
  const sent: unknown[] = [];
  const api: Api = {
    get: unused,
    text: unused,
    post: async <T>(path: string, body: unknown): Promise<T> => {
      sent.push([path, body]);
      throw lost();
    },
  };
  const store = new UnsentStore();
  const target = { id: 'task-a', revision: 7 };
  const cause: unknown = await sendDirection({
    api,
    store,
    opened: target,
    live: target,
    kind: 'answer',
    question: '下限はいくつですか？',
    input: { note: '棚 A は 12 個' },
  }).then(
    () => assert.fail('失敗するはずの送信が成功しました'),
    (error: unknown) => error,
  );
  const kept = store.get('task-a', 'answer');
  assert.equal(kept?.note, '棚 A は 12 個');

  const [ja, en] = bothOf(() => formNotes({ cause, kept: true }, false, true, true).join('\n'));
  assert.match(ja, /^送信を確認できません。入力は残しています/);
  assert.match(en, /^Could not confirm that your input was sent\. It has been kept\./);
  assert.equal(sent.length, 1);
  assert.equal(store.get('task-a', 'answer'), kept);
});

test('結果が不明な提案は、言語を替えただけでは送り直さず、照合では同じ内容を送る', async () => {
  const bodies: unknown[] = [];
  const api: SettingsApi = {
    get: unused,
    post: async <T>(_path: string, body: unknown): Promise<T> => {
      bodies.push(body);
      throw lost();
    },
  };
  let state = confirm(edited());
  const send = async () => {
    const { change, pending, project } = state;
    assert.ok(pending && change?.preview);
    const failure = await proposeChange(api, project, pending, change.preview, admin).then(
      () => assert.fail('失敗するはずの提案が成功しました'),
      (error: unknown) => describeSettingsFailure(error, 'send'),
    );
    assert.equal(failure.kind, 'unknown');
    state = play(state, { type: 'uncertain' });
    return failure;
  };

  const failure = await send();
  assert.match(bothOf(() => failure.message)[1], /Select “Check proposal result”/);
  assert.equal(bodies.length, 1);
  assert.equal(state.step, 'confirm');

  setLanguage('en');
  await send();
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], bodies[0]);
});
