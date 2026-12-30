import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  actionLabel,
  arrangeActions,
  availableActions,
  awaitsUnmet,
  canRequestWithAmend,
  footerNote,
  openQuestion,
  opensDialog,
  publishNote,
  questionFor,
  redirectModes,
} from '../src/features/actions/available';
import { TaskActions } from '../src/features/actions/index';
import { briefLength, draftOf, editedBrief } from '../src/features/actions/brief';
import {
  actionBody,
  describeFailure,
  InputError,
  isUncertain,
  patchPath,
  sendAction,
  sendDirection,
  StaleTaskError,
} from '../src/features/actions/request';
import { DirectionGuide } from '../src/features/actions/direction-dialog';
import { DirectionNotes } from '../src/features/actions/review-notes';
import { recordAfter, UnsentStore, unsentFor } from '../src/features/actions/unsent';
import type { Api } from '../src/lib/api';
import type { ActionKind, Brief, Catalog, Detail, Output, Task } from '../src/lib/types';

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-a',
  revision: 7,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: '残数の表示を直す',
    request: '残数を 0 未満にしない',
    mode: 'auto',
    context: 'shared',
    backend: 'local',
    lenses: [],
  },
  created: 1,
  updated: 2,
  base: '0123456789ab',
  branch: 'main',
  demo: false,
  excluded: 0,
  agent_names: { decide: 'owner' },
  context_digest: 'context-a',
  candidate: {
    id: 'candidate-a',
    digest: 'digest-a',
    paths: ['src/a.ts', 'src/b.ts'],
    added: 2,
    deleted: 1,
    summary: '下限を設けた',
  },
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 3,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  ...overrides,
});

const detail = (overrides: Partial<Task> = {}, rest: Partial<Omit<Detail, 'task'>> = {}): Detail => ({
  task: task(overrides),
  actions: [],
  history: [],
  decision: { verdict: 'pass' },
  ...rest,
});

const output = (overrides: Partial<Output> = {}): Output => ({
  ref: 'task-a@3',
  kind: 'research',
  digest: 'output-a',
  title: '調査結果',
  ...overrides,
});

interface Sent {
  path: string;
  body: unknown;
}

function fakeApi(reply: () => Promise<unknown>): { api: Api; sent: Sent[] } {
  const sent: Sent[] = [];
  const api: Api = {
    get: () => Promise.reject(new Error('unexpected get')),
    post: async <T>(path: string, body: unknown): Promise<T> => {
      sent.push({ path, body: JSON.parse(JSON.stringify(body)) });
      return (await reply()) as T;
    },
    text: () => Promise.reject(new Error('unexpected text')),
  };
  return { api, sent };
}

const failure = (status: number, message = '拒否しました') => Object.assign(new Error(message), { status });

describe('使える操作', () => {
  it('サーバーが示さない操作と未知の操作を出さない', () => {
    const actions = ['revise', 'merge'] as ActionKind[];
    assert.deepEqual(availableActions(detail({}, { actions }), true), ['revise', 'download']);
    assert.deepEqual(availableActions(detail({ state: 'running' }), true), []);
    assert.deepEqual(availableActions(detail({ candidate: undefined }), true), []);
  });

  it('参照元の警告と試作の停止中は、承認・公開・保存を出さない', () => {
    const actions: ActionKind[] = ['accept', 'revise', 'cancel'];
    const warned = detail({}, { actions, source_warning: '参照元を確認できません' });
    assert.deepEqual(availableActions(warned, true), ['revise', 'cancel']);
    const outputs = [output({ kind: 'trial', withdrawn: true })];
    const stopped = detail({ outputs }, { actions });
    assert.deepEqual(availableActions(stopped, true), ['revise', 'cancel']);
    assert.match(footerNote(stopped.task), /納品停止中/);
  });

  it('引き継げる成果があるときだけ、続きの依頼を出す', () => {
    const done = detail({ state: 'delivered', outputs: [output()], candidate: undefined });
    assert.deepEqual(availableActions(done, true), ['follow']);
    assert.deepEqual(availableActions(done, false), []);
    assert.deepEqual(availableActions({ ...done, source_warning: '停止中' }, true), []);
  });

  it('主操作を 1 つに決め、取り消しを主操作にしない', () => {
    assert.deepEqual(arrangeActions(['accept', 'revise', 'cancel', 'amend', 'download']), {
      primary: 'accept',
      secondary: ['revise', 'download'],
      minor: ['cancel', 'amend'],
    });
    assert.equal(arrangeActions(['revise', 'cancel']).primary, 'revise');
    assert.equal(arrangeActions(['cancel']).primary, undefined);
  });

  it('着手前の質問への修正依頼は、回答として見せる', () => {
    const asked = task({ problem: { code: 'planning_question', message: '下限はいくつですか？' } });
    assert.equal(actionLabel('revise', asked), '回答する');
    assert.equal(actionLabel('revise', task()), '修正を依頼');
    assert.equal(openQuestion('revise', detail(asked)), '下限はいくつですか？');
  });

  it('未実施の作業への回答に、以前の総合判断の質問を付けない', () => {
    const remaining = '棚 A と棚 B の在庫数を調べる';
    const items = [{ feature: '在庫システム', reason: '最新の数が条件に必要', done: '', remaining }];
    const problem = { code: 'unmet', message: '止めました' };
    const unmet = { id: 'attempt-a', stage: 'decide' as const, items };
    const judgment = { verdict: 'unsure' as const, action: '以前の質問', responses: [] };
    const stopped = detail({ state: 'blocked', problem, unmet }, { judgment });
    assert.equal(awaitsUnmet(stopped.task), true);
    assert.equal(questionFor('answer', stopped), '');
    assert.equal(openQuestion('answer', stopped), `未実施の作業: 「在庫システム」${remaining}`);
    const guide = renderToStaticMarkup(createElement(DirectionGuide, { kind: 'answer', detail: stopped }));
    for (const part of ['在庫システム', remaining, '必要な理由: 最新の数が条件に必要'])
      assert.ok(guide.includes(part), part);
    assert.match(footerNote(stopped.task), /未実施の作業への回答/);
    // 片付けが先に要る間と、処理が再び動いている間は、回答を求めない。
    assert.equal(awaitsUnmet({ ...stopped.task, active: { started: 0, deadline: 1 } }), false);
    assert.equal(awaitsUnmet({ ...stopped.task, state: 'running' }), false);
  });

  it('承認できない相談の提案は、新しい依頼への引き継ぎを主操作にする', () => {
    const definition = { url: 'https://github.com/example/shop', commit: 'c', digest: 'd' };
    const base: Partial<Task> = { state: 'proposal', stage: 'respond', candidate: undefined, definition };
    const outputs = [output({ kind: 'plan' })];
    const actions: ActionKind[] = ['cancel', 'redirect'];
    const open = detail({ ...base, outputs }, { actions });
    assert.equal(arrangeActions(availableActions(open, true)).primary, 'follow');
    // 承認できる提案と従来のプロジェクトでは、今までどおり引き継ぎを出さない。
    const approvable = detail({ ...base, outputs }, { actions: ['approve', 'cancel'] });
    assert.deepEqual(availableActions(approvable, true), ['approve', 'cancel']);
    const former = detail({ ...base, definition: undefined, outputs }, { actions });
    assert.deepEqual(availableActions(former, true), actions);
  });

  it('補足を添えられる再試行だけダイアログを開く', () => {
    const undecided = { code: 'environment', message: '' };
    assert.equal(opensDialog('retry', task({ stage: 'choose', problem: undecided })), true);
    assert.equal(opensDialog('retry', task({ stage: 'implement', problem: undecided })), false);
    const limited = { code: 'timeout', message: '' };
    assert.equal(opensDialog('retry', task({ stage: 'implement', problem: limited })), true);
    assert.equal(opensDialog('retry', task({ stage: 'verify', problem: limited })), false);
    assert.equal(opensDialog('pause', task()), false);
    for (const kind of ['accept', 'approve', 'publish', 'reconcile', 'cancel'] as const)
      assert.equal(opensDialog(kind, task()), true);
  });

  it('検証済みで未着手の指示がないときだけ、条件の変更と実装を同時に頼める', () => {
    assert.equal(canRequestWithAmend(task({ checked: 'digest-a' })), true);
    assert.equal(canRequestWithAmend(task({ checked: 'digest-old' })), false);
    const pending = task({ checked: 'digest-a', stage: 'implement', guidance: '直してください' });
    assert.equal(canRequestWithAmend(pending), false);
  });

  it('知識案と資料のみの依頼では、選べる訂正先を絞る', () => {
    const study = { ref: 'task-a@3', fingerprint: 'study-a' };
    assert.deepEqual(redirectModes(task({ study })).modes, ['research']);
    assert.equal(redirectModes(task({ notes_only: true })).modes.includes('plan'), false);
  });

  it('訂正先の初期値は、選べる進め方だけから決める', () => {
    assert.equal(redirectModes(task({ preference: 'epic' })).initial, 'epic');
    assert.equal(redirectModes(task({ outputs: [output()] })).initial, 'research');
    assert.equal(redirectModes(task({ preference: 'quick' })).initial, 'ask');
    assert.equal(redirectModes(task({ outputs: [output({ kind: 'trial' })] })).initial, 'ask');
    assert.equal(redirectModes(task()).initial, 'ask');
  });

  it('未知の状態と工程でも、確認を促す言葉を出す', () => {
    const running = (stage: string) => footerNote(task({ state: 'running', stage: stage as Task['stage'] }));
    assert.equal(running('verify'), '検証を進めています');
    assert.equal(running('audit'), '処理を進めています');
    assert.equal(running('constructor'), '処理を進めています');
    assert.equal(footerNote(task({ state: 'archived' as Task['state'] })), '状態を確認してください');
  });

  it('公開の結果が不明なときは、通信中と区別し、承認済みの差分の照合だけを示す', () => {
    const problem = { code: 'publish_unconfirmed', message: '公開できたかを確認できません' };
    const open = detail({ state: 'publishing', problem }, { actions: ['reconcile'] });
    const running = task({ state: 'publishing' });
    // 照合が主操作のまま、承認済みのパッチも受け取れる。
    assert.deepEqual(availableActions(open, true), ['reconcile', 'download']);
    assert.equal(arrangeActions(availableActions(open, true)).primary, 'reconcile');
    assert.match(footerNote(open.task), /結果を確認できていません/);
    assert.match(footerNote(running), /照会しています/);

    assert.match(publishNote('reconcile', open.task), /^承認済みの差分だけを.*上書きとマージは行いません/);
    assert.match(publishNote('reconcile', running), /^公開処理がまだ続いている場合があります/);
    assert.doesNotMatch(publishNote('publish', task({ state: 'approved' })), /照合/);
  });

  it('フッターに、示された操作だけをボタンとして出し、取り消しを判断の操作と別の組にする', () => {
    const catalog: Catalog = {
      projects: {},
      backends: {},
      context: 'shared',
      backend: 'local',
      concurrency: 1,
      max_reworks: 2,
      orchestrator: 'owner',
      manage: false,
      git_profiles: [],
    };
    const unused = () => assert.fail('描画だけで呼ばれた');
    // 組ごとのボタンの名前。空の組も、余分な隙間になるので見逃さない。
    const groups = (view: Detail) => {
      const html = renderToStaticMarkup(
        createElement(TaskActions, {
          api: fakeApi(async () => ({})).api,
          detail: view,
          catalog,
          notify: unused,
          refresh: unused,
          select: unused,
          onNew: unused,
        }),
      );
      // 先頭の 2 つは、状態の説明と、全体を囲む枠の始まり。
      const rows = html.split(/<div[^>]*>/).slice(2);
      return rows.map((row) =>
        [...row.matchAll(/<button.*?<\/button>/g)].map(([button]) => button.replace(/<[^>]*>/g, '')),
      );
    };
    assert.deepEqual(groups(detail({}, { actions: ['accept', 'revise', 'cancel'] })), [
      ['取り消す'],
      ['修正を依頼', 'パッチを保存', '差分を承認'],
    ]);
    const idle = { candidate: undefined };
    assert.deepEqual(groups(detail(idle, { actions: ['cancel'] })), [['取り消す']]);
    assert.deepEqual(groups(detail(idle, { actions: ['revise'] })), [['修正を依頼']]);
    assert.deepEqual(groups(detail(idle)), []);
  });
});

describe('送信', () => {
  it('確認した版を送り、使わない項目を JSON に含めない', async () => {
    const { api, sent } = fakeApi(async () => ({ id: 'task-a', revision: 8 }));
    await sendAction(api, task(), task(), 'accept');
    assert.deepEqual(sent, [
      { path: '/api/tasks/task-a/actions', body: { kind: 'accept', note: '', revision: 7 } },
    ]);
  });

  it('版が進んだか別のタスクなら、何も送らない', async () => {
    const { api, sent } = fakeApi(async () => ({}));
    await assert.rejects(sendAction(api, task(), task({ revision: 8 }), 'accept'), StaleTaskError);
    await assert.rejects(sendAction(api, task(), task({ id: 'task-b' }), 'accept'), StaleTaskError);
    assert.equal(sent.length, 0);
  });

  it('条件変更の進め方を、サーバーの別々の項目に写す', () => {
    const body = (implement: 'review' | 'needed' | 'now') =>
      JSON.parse(JSON.stringify(actionBody(task(), 'amend', { criterion: '0 と表示', replace: 0, implement })));
    const base = { kind: 'amend', note: '', revision: 7, criterion: '0 と表示', replace: 0 };
    assert.deepEqual(body('review'), base);
    assert.deepEqual(body('needed'), { ...base, implement_if_needed: true });
    assert.deepEqual(body('now'), { ...base, implement_now: true });
  });

  it('受理されなかったことが確かな応答だけを、確定した失敗と扱う', () => {
    assert.equal(isUncertain(failure(400)), false);
    assert.equal(isUncertain(failure(401)), false);
    assert.equal(isUncertain(new InputError('未入力')), false);
    for (const error of [failure(409), failure(504), failure(0), new TypeError('failed')])
      assert.equal(isUncertain(error), true);
    assert.equal(describeFailure(failure(400, '補足が長すぎます'), true), '補足が長すぎます');
    assert.match(describeFailure(failure(409), true), /送信を確認できません/);
    assert.match(describeFailure(new TypeError('failed'), false), /もう一度操作する前に/);
  });

  it('保存するパッチを、表示中の差分に固定する', () => {
    assert.equal(patchPath('task-a', 'sha:1'), '/api/tasks/task-a/patch?digest=sha%3A1');
  });
});

describe('未送信の入力', () => {
  const request = (api: Api, store: UnsentStore, input: { note: string; paths?: string[] }) => ({
    api,
    store,
    opened: task(),
    live: task(),
    kind: 'revise' as const,
    question: '負の在庫も対象ですか？',
    input,
  });

  it('応答を失ったら、質問と修正先を添えて残し、自動では再送しない', async () => {
    const { api, sent } = fakeApi(() => Promise.reject(new TypeError('failed')));
    const store = new UnsentStore();
    await assert.rejects(sendDirection(request(api, store, { note: '対象外です', paths: ['src/a.ts'] })));
    assert.equal(sent.length, 1);
    assert.deepEqual(store.get('task-a', 'revise'), {
      revision: 7,
      question: '負の在庫も対象ですか？',
      note: '対象外です',
      paths: ['src/a.ts'],
    });
  });

  it('別のタスクと別の操作には出さない', async () => {
    const { api } = fakeApi(() => Promise.reject(failure(409)));
    const store = new UnsentStore();
    await assert.rejects(sendDirection(request(api, store, { note: '対象外です' })));
    assert.equal(store.get('task-b', 'revise'), undefined);
    assert.equal(store.get('task-a', 'answer'), undefined);
  });

  it('応答を失った後に版が進んだら、同じ入力を送らずに残す', async () => {
    const { api, sent } = fakeApi(async () => ({}));
    const store = new UnsentStore();
    const late = { ...request(api, store, { note: '対象外です' }), live: task({ revision: 8 }) };
    await assert.rejects(sendDirection(late), StaleTaskError);
    assert.equal(sent.length, 0);
    assert.equal(store.get('task-a', 'revise')?.note, '対象外です');
  });

  it('受理されたら消す', async () => {
    const { api } = fakeApi(async () => ({ id: 'task-a', revision: 8 }));
    const store = new UnsentStore();
    store.keep('task-a', 'revise', { note: '前回', question: '', revision: 6 });
    await sendDirection(request(api, store, { note: '今回' }));
    assert.equal(store.get('task-a', 'revise'), undefined);
  });

  it('入力の不足は送信せず、未送信としても残さない', async () => {
    const { api, sent } = fakeApi(async () => ({}));
    const store = new UnsentStore();
    await assert.rejects(sendDirection(request(api, store, { note: '' })), InputError);
    await assert.rejects(sendDirection(request(api, store, { note: 'a', paths: [] })), InputError);
    assert.equal(sent.length, 0);
    assert.equal(store.get('task-a', 'revise'), undefined);
  });

  it('書き直しは反映し、空にした欄や外した絞り込みでは消さない', () => {
    const store = new UnsentStore();
    store.edit('task-a', 'revise', { note: '失敗前の下書き' });
    assert.equal(store.get('task-a', 'revise'), undefined);
    store.keep('task-a', 'revise', { note: '初稿', question: '', revision: 7, paths: ['src/a.ts'] });
    store.edit('task-a', 'revise', { note: '改稿', paths: ['src/b.ts'] });
    store.edit('task-a', 'revise', { note: '', paths: undefined });
    assert.deepEqual(store.get('task-a', 'revise'), {
      note: '改稿',
      question: '',
      revision: 7,
      paths: ['src/b.ts'],
    });
  });

  it('直後に保存された同じ種類の記録だけを、受領の手がかりにする', () => {
    const kept = { note: '対象外です', question: '', revision: 7 };
    const history = [
      { revision: 7, at: 1, kind: 'revise', detail: '以前の指示' },
      { revision: 8, at: 2, kind: 'revise', detail: '修正を依頼しました' },
    ];
    assert.equal(recordAfter(history, 'revise', kept)?.revision, 8);
    assert.equal(recordAfter(history, 'answer', kept), undefined);
  });

  it('接続ごとに分け、別の資格情報に引き継がない', () => {
    const first = fakeApi(async () => ({})).api;
    const second = fakeApi(async () => ({})).api;
    assert.equal(unsentFor(first), unsentFor(first));
    assert.notEqual(unsentFor(first), unsentFor(second));
  });
});

describe('修正を依頼する前の説明', () => {
  const notes = (view: Detail) => renderToStaticMarkup(createElement(DirectionNotes, { detail: view }));

  it('総合判断の質問は担当に渡り、個別レビューの質問は渡らないと伝える', () => {
    const judgment = { verdict: 'unsure' as const, action: '再送は対象ですか', responses: [] };
    const asked = notes(detail({}, { judgment, decision: { verdict: 'unsure' } }));
    assert.match(asked, /再送は対象ですか.*この質問と下の指示を担当に渡します/);
    assert.doesNotMatch(asked, /渡りません/);
    const held = notes(detail({}, { decision: { verdict: 'unsure', questions: ['scope'] } }));
    assert.match(held, /確認中の質問は担当に渡りません/);
    assert.doesNotMatch(held, /担当に渡します/);
    assert.equal(notes(detail()), '');
  });

  it('不採用の理由は最新の判断の分だけを示し、解除したら消す', () => {
    const judgment = { verdict: 'pass' as const, action: '', responses: [] };
    const record = { candidate_id: 'candidate-a', digest: 'digest-a', inputs: '', reports: {}, judgment };
    const decisions = ['one', 'two'].map((id) => ({ ...record, id }));
    const older = { revision: 5, ref: 'decision-1', mode: 'reject' as const, reason: '以前の理由' };
    const latest = { revision: 6, ref: 'decision-2', mode: 'reject' as const, reason: '最新の理由' };
    const rejected = notes(detail({ decisions, feedback: [older, latest] }));
    assert.match(rejected, /判断 2 を不採用にした理由.*最新の理由.*この理由は担当に渡りません/);
    assert.doesNotMatch(rejected, /以前の理由/);
    const cleared = { ...latest, revision: 7, mode: 'clear' as const, reason: '解除の理由' };
    assert.equal(notes(detail({ decisions, feedback: [older, latest, cleared] })), '');
  });
});

describe('提案の編集', () => {
  const brief: Brief = {
    goal: '残数を 0 に保つ',
    criteria: ['超過なら 0'],
    approach: ['下限を設ける'],
    excludes: [],
    question: '0 と表示しますか？',
  };

  it('変更がなければ編集なしとして承認する', () => {
    assert.equal(editedBrief(draftOf(brief), brief), undefined);
  });

  it('触れた項目だけを直し、確認事項を変えない', () => {
    const draft = { ...draftOf(brief), criteria: ' 超過なら 0 \n\n同数でも 0', parallel: true };
    assert.deepEqual(editedBrief(draft, brief), {
      ...brief,
      criteria: ['超過なら 0', '同数でも 0'],
      parallel: true,
    });
  });

  it('合計を文字単位で数える', () => {
    assert.equal(
      briefLength({ goal: '𠮷野', criteria: ['あ'], approach: ['い'], excludes: [], question: '' }),
      4,
    );
  });
});
