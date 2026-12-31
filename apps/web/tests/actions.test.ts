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
  followMode,
  footerNote,
  openQuestion,
  opensDialog,
  publishNote,
  pullEntry,
  questionFor,
  redirectModes,
  redirectNote,
} from '../src/features/actions/available';
import { Dialog } from '../src/components/ui/dialog';
import { AcceptanceNotes, AcceptDialog } from '../src/features/actions/accept-dialog';
import { ApproveDialog } from '../src/features/actions/approve-dialog';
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
import {
  recordAfter,
  type UnsentEntry,
  UnsentStore,
  unsentFor,
  unsentInputs,
} from '../src/features/actions/unsent';
import type { Api } from '../src/lib/api';
import type { ActionKind, Brief, Catalog, Detail, Output, PullFeed, PullReview, Task } from '../src/lib/types';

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

const review = (phase: PullReview['phase'], head = 'commit-a'): PullReview => ({
  head,
  round: 1,
  phase,
  summary: '',
  seen: [],
  comments: [],
  ci: 'success',
});
/** 発行した版のまま、下書きだけが解除された PR。 */
const undrafted: PullFeed = {
  head: 'commit-a',
  status: 'open',
  draft: false,
  ci: 'success',
  comments: [],
  partial: false,
};
/** 発行した版のまま開いている PR。 */
const issued = (overrides: Partial<Task> = {}, rest: Partial<Omit<Detail, 'task'>> = {}): Detail =>
  detail(
    {
      pr_first: true,
      state: 'published',
      published_url: 'https://github.com/example/shop/pull/7',
      pr_head: 'commit-a',
      pr_status: 'open',
      ...overrides,
    },
    rest,
  );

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
    assert.deepEqual(arrangeActions(['accept', 'revise', 'cancel', 'amend', 'download'], task()), {
      primary: 'accept',
      secondary: ['revise', 'download'],
      minor: ['cancel', 'amend'],
    });
    assert.equal(arrangeActions(['revise', 'cancel'], task()).primary, 'revise');
    assert.equal(arrangeActions(['cancel'], task()).primary, undefined);
    // 進行中の一時停止は選べるだけで、勧めない。
    const { primary, secondary } = arrangeActions(['pause', 'cancel'], task({ state: 'running' }));
    assert.deepEqual([primary, secondary], [undefined, ['pause']]);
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
    assert.equal(arrangeActions(availableActions(open, true), open.task).primary, 'follow');
    // 開発に決まっている引き継ぎだけ、進め方を指定する。
    assert.equal(followMode(open), 'plan');
    assert.equal(followMode(detail({ state: 'delivered', outputs: [output()] })), undefined);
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

  it('依頼の訂正では、届いた提案を承認できるときだけ、承認後に始まると伝える', () => {
    const definition = { url: 'https://github.com/example/shop', commit: 'c', digest: 'd' };
    const survey = { commit: 'c', files: 1, bytes: 1, tests: 0 };
    const environment = { name: 'node', image: 'node:24', reason: '版が合う', survey };
    // 従来のプロジェクトと、作業環境を決めて受け付けた依頼は、訂正後の提案も承認できる。
    for (const approvable of [task(), task({ definition, environment })])
      assert.match(redirectNote(approvable), /提案の承認後に始まります。$/);
    const consulted = redirectNote(task({ definition }));
    assert.match(consulted, /提案は承認できません。.*「この成果から依頼」/);
    assert.doesNotMatch(consulted, /承認後に始まります/);
    // 開発の提案を選べない依頼では、どちらも伝えない。
    const study = { ref: 'task-a@3', fingerprint: 'study-a' };
    for (const limited of [task({ definition, notes_only: true }), task({ study })])
      assert.doesNotMatch(redirectNote(limited), /開発|承認/);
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
    assert.equal(arrangeActions(availableActions(open, true), open.task).primary, 'reconcile');
    assert.match(footerNote(open.task), /結果を確認できていません/);
    assert.match(footerNote(running), /照会しています/);

    assert.match(publishNote('reconcile', open.task), /^承認済みの差分だけを.*上書きとマージは行いません/);
    assert.match(publishNote('reconcile', running), /^公開処理がまだ続いている場合があります/);
    assert.doesNotMatch(publishNote('publish', task({ state: 'approved' })), /照合/);
  });

  it('PR で承認する依頼では、差分の承認を出さず、作成の再試行とマージ状態の確認を分ける', () => {
    const problem = { code: 'publish', message: '権限がありません' };
    const ready = detail({ pr_first: true }, { actions: ['accept', 'publish', 'revise', 'cancel'] });
    assert.deepEqual(availableActions(ready, true), ['publish', 'revise', 'cancel', 'download']);
    // 自動で作成する間は、手動の公開を求めない。失敗した後だけ、再試行を主操作にする。
    const layout = (shown: Task) => arrangeActions(availableActions({ ...ready, task: shown }, true), shown);
    assert.deepEqual(layout(ready.task), {
      primary: undefined,
      secondary: ['revise'],
      minor: ['publish', 'cancel', 'download'],
    });
    assert.equal(layout({ ...ready.task, problem }).primary, 'publish');
    assert.match(footerNote(ready.task), /自動で作成します/);
    assert.match(footerNote({ ...ready.task, problem }), /作成できていません/);
    assert.match(publishNote('publish', ready.task), /マージは行いません。差分の承認は、作成した PR で/);
    // 受付時に固定されていない依頼は、GitHub があっても今までどおり画面で承認する。
    const former = detail({ github: 'example/shop' }, { actions: ['accept', 'revise', 'cancel'] });
    assert.equal(arrangeActions(availableActions(former, true), former.task).primary, 'accept');
    assert.doesNotMatch(publishNote('publish', former.task), /承認/);

    // 結果が不明な公開の照合は確認を挟み、まだ承認されていない差分を承認済みと呼ばない。
    const publishing = task({ pr_first: true, state: 'publishing' });
    assert.equal(actionLabel('reconcile', publishing), '公開の結果を照合');
    assert.equal(opensDialog('reconcile', publishing), true);
    assert.match(publishNote('reconcile', publishing), /検証済みの差分だけを/);
    assert.doesNotMatch(publishNote('reconcile', publishing), /承認済み/);
    const published = task({ pr_first: true, state: 'published' });
    assert.equal(actionLabel('reconcile', published), 'マージ状態を確認');
    assert.equal(opensDialog('reconcile', published), false);
  });

  it('発行済みの PR を修正する間は、作成ではなく同じ PR の更新として案内する', () => {
    const published_url = 'https://github.com/example/shop/pull/7';
    const revised = (overrides: Partial<Task> = {}) =>
      task({ pr_first: true, published_url, pr_previous: 'commit-a', ...overrides });
    const problem = { code: 'publish', message: '権限がありません' };
    assert.equal(actionLabel('publish', revised()), 'ドラフト PR を更新');
    assert.match(footerNote(revised()), /同じドラフト PR を自動で更新します/);
    assert.match(footerNote(revised({ problem })), /更新できていません。前に発行した PR は残っています/);
    assert.match(publishNote('publish', revised()), /別の PR の作成とマージは行いません/);
    const lost = { code: 'publish_unconfirmed', message: '確認できません' };
    const unsure = publishNote('reconcile', revised({ state: 'publishing', problem: lost }));
    assert.match(unsure, /^検証済みの差分だけを、前に発行した PR と照合します。.*別の PR の作成/);
    assert.doesNotMatch(unsure, /から作成します/);

    // 開いた PR では、修正を依頼でき、状態の確認は補助にする。
    const open: Partial<Task> = { pr_first: true, state: 'published', published_url, pr_status: 'open' };
    const view = detail({ ...open, pr_head: 'commit-a' }, { actions: ['reconcile', 'revise'] });
    assert.deepEqual(arrangeActions(availableActions(view, true), view.task), {
      primary: undefined,
      secondary: ['revise'],
      minor: ['reconcile', 'download'],
    });
    const guide = (shown: Detail) =>
      renderToStaticMarkup(createElement(DirectionGuide, { kind: 'revise', detail: shown }));
    assert.match(guide(view), /同じドラフト PR を更新.*マージしないで.*解除した PR は更新できません/);
    assert.doesNotMatch(guide(detail({ pr_first: true })), /ドラフト PR/);
    assert.doesNotMatch(guide(detail({ published_url })), /ドラフト PR/);
  });

  it('修正前の版がマージされたら、新しい依頼とパッチの保存だけへ案内する', () => {
    const problem = { code: 'previous_merged', message: 'マージ済みです' };
    const outputs = [output({ kind: 'trial' })];
    const held = detail({ pr_first: true, pr_previous: 'commit-a', problem, outputs }, { actions: ['cancel'] });
    assert.deepEqual(availableActions(held, true), ['follow', 'cancel', 'download']);
    assert.deepEqual(availableActions(held, false), ['cancel', 'download']);
    assert.equal(arrangeActions(availableActions(held, true), held.task).primary, 'follow');
    assert.equal(followMode(held), 'plan');
    assert.match(footerNote(held.task), /前に発行した版がマージ済み.*修正版は反映されていません/);
    // ほかの理由で更新できないだけなら、今までどおり同じ依頼で続ける。
    const failed = detail({ ...held.task, problem: { ...problem, code: 'publish' } }, { actions: ['publish'] });
    assert.deepEqual(availableActions(failed, true), ['publish', 'download']);
  });

  it('PR の状態は、マージを確かめたときだけ、マージ済みと伝える', () => {
    const note = (pr_status?: Task['pr_status'], more: Partial<Task> = {}) =>
      footerNote(task({ pr_first: true, state: 'published', pr_status, ...more }));
    assert.match(note(), /レビュー結果はまだありません$/);
    assert.equal(note('open'), note());
    assert.match(note('changed'), /発行した版と違います/);
    assert.match(note('closed'), /マージされずに閉じられました/);
    assert.match(note('merged'), /マージを確認しました/);
    assert.match(note('draft' as Task['pr_status']), /GitHub で確認してください/);
    const outputs = [output({ kind: 'trial', withdrawn: true })];
    // 止めた後に確かめた事実は、停止中と並べて残す。
    assert.match(note('closed', { outputs }), /閉じられました。引き継ぎは停止中です$/);
    assert.match(note('merged', { outputs }), /マージを確認しました。引き継ぎは停止中です$/);
    assert.equal(footerNote(task({ state: 'published' })), 'ドラフト PR を作成済みです');
  });

  it('使えない版の PR では、マージを待つと伝えず、修正の依頼も出さない', () => {
    const open: Partial<Task> = { pr_first: true, state: 'published', pr_head: 'commit-a', pr_status: 'open' };
    const outputs = [output({ kind: 'trial', withdrawn: true })];
    const actions: ActionKind[] = ['reconcile', 'revise'];
    const note = ({ source_warning, task: shown }: Detail) => footerNote(shown, Boolean(source_warning));
    const stopped = detail({ ...open, outputs }, { actions });
    // サーバーは、参照元の警告があっても修正の依頼を示す。
    const warned = detail(open, { actions, source_warning: '参照元を確認できません' });
    for (const held of [stopped, warned]) assert.deepEqual(availableActions(held, true), ['reconcile']);
    assert.equal(note(stopped), 'この PR はマージしないでください。引き継ぎは停止中です');
    assert.equal(note(warned), 'この PR はマージしないでください。参照元の確認が必要です');

    const resumed = detail({ ...open, outputs: [output({ kind: 'trial' })] }, { actions });
    assert.deepEqual(availableActions(resumed, true), ['reconcile', 'revise', 'download']);
    // 再開しても、レビューの結果が届くまでは、マージを待っているようには伝えない。
    assert.equal(note(resumed), '今の版のレビュー結果はまだありません');
  });

  it('GitHub で確かめる番のときだけ PR を開くことを主操作にし、ほかの間も開けるようにする', () => {
    for (const phase of ['clear', 'attention', 'incomplete'] as const)
      assert.equal(pullEntry(issued({ pr_review: review(phase) })), 'default', phase);
    const pr_review = review('clear');
    const waiting: Partial<Task>[] = [
      // 作成した直後、前の版のレビューだけがある間、修正候補を反映する前。
      {},
      { pr_review: review('clear', 'commit-old') },
      { pr_review: review('fix') },
      // 発行した版と違うか、もう決まった PR。
      { pr_review, pr_status: 'changed' },
      { pr_review, pr_status: 'closed' },
      { pr_review, pr_status: 'merged' },
      // 引き継ぎを止めた版。
      { pr_review, outputs: [output({ kind: 'trial', withdrawn: true })] },
    ];
    for (const overrides of waiting)
      assert.equal(pullEntry(issued(overrides)), 'outline', JSON.stringify(overrides));
    assert.equal(pullEntry(issued({ pr_review }, { source_warning: '停止中' })), 'outline');
    // 下書きを解除した後は、自動の処理を待たない。候補が入っていないことは伝え続ける。
    const lifted = issued({ pr_feed: undrafted, pr_review: review('fix') });
    assert.equal(pullEntry(lifted), 'default');
    assert.match(footerNote(lifted.task), /修正候補はまだ PR に入っていません/);
    // PR がないか、差分を作り直している間と、ほかの方式では出さない。
    for (const other of [{ published_url: undefined }, { state: 'running' as const }, { pr_first: undefined }])
      assert.equal(pullEntry(issued(other)), null);
  });

  it('修正を頼むと使わなくなる修正候補と、下書きに戻す必要を、送る前に伝える', () => {
    const guide = (overrides: Partial<Task>) =>
      renderToStaticMarkup(createElement(DirectionGuide, { kind: 'revise', detail: issued(overrides) }));
    const proposed = guide({ pr_review: review('fix') });
    assert.match(proposed, /修正候補は使わなくなります/);
    assert.doesNotMatch(proposed, /下書きに戻して/);
    const lifted = guide({ pr_feed: undrafted });
    assert.match(lifted, /先に GitHub で下書きに戻してください/);
    assert.doesNotMatch(lifted, /修正候補/);
  });

  it('提案の承認では、差分の承認先が別にあることを、PR で承認する依頼だけに伝える', () => {
    const unused = () => assert.fail('描画だけで呼ばれた');
    const approval = (overrides: Partial<Task>) => {
      const session = {
        api: fakeApi(async () => ({})).api,
        detail: detail({ state: 'proposal', stage: 'plan', github: 'example/shop', ...overrides }),
        busy: false,
        run: unused,
        settle: unused,
        refresh: unused,
        close: unused,
        leave: unused,
      };
      return renderToStaticMarkup(createElement(Dialog, null, createElement(ApproveDialog, { session })));
    };
    assert.match(approval({ pr_first: true }), /承認するのは提案だけです。.*example\/shop.*ドラフト PR で確認/);
    assert.doesNotMatch(approval({}), /ドラフト PR|example\/shop/);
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
    const footer = (view: Detail) =>
      renderToStaticMarkup(
        createElement(TaskActions, {
          api: fakeApi(async () => ({})).api,
          detail: view,
          catalog,
          notify: unused,
          refresh: unused,
          select: unused,
          onNew: unused,
          navigation: { current: null },
        }),
      );
    // 組ごとのボタンの名前。空の組も、余分な隙間になるので見逃さない。
    const groups = (view: Detail) => {
      // 先頭の 2 つは、状態の説明と、全体を囲む枠の始まり。
      const rows = footer(view)
        .split(/<div[^>]*>/)
        .slice(2);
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

    // 開いた PR ではリンクを並べ、照合のボタンも押せるまま残す。GitHub の PR でない URL は開かせない。
    const open = issued({ pr_review: review('clear') }, { actions: ['reconcile', 'revise'] });
    assert.deepEqual(groups(open), [['マージ状態を確認', 'パッチを保存'], ['修正を依頼']]);
    assert.match(
      footer(open),
      /<a href="https:\/\/github\.com\/example\/shop\/pull\/7" target="_blank" rel="noopener noreferrer"[^>]*>GitHub で PR を開く/,
    );
    const elsewhere = { ...open, task: { ...open.task, published_url: 'https://example.com/pull/7' } };
    assert.doesNotMatch(footer(elsewhere), /<a /);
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

  it('承認の前には、受領の記録がない入力だけを、そのタスクの分だけ示す', () => {
    const store = new UnsentStore();
    const kept = { note: '負の在庫は対象外です', question: '', revision: 7 };
    const history = [{ revision: 8, at: 2, kind: 'revise', detail: `修正を依頼しました。${kept.note}` }];
    const kinds = (view: Detail) => unsentInputs(store, view).map(({ kind }) => kind);
    store.keep('task-a', 'revise', kept);
    store.keep('task-b', 'answer', kept);
    assert.deepEqual(kinds(detail()), ['revise']);
    assert.deepEqual(kinds(detail({ id: 'task-b' })), ['answer']);
    assert.deepEqual(kinds(detail({ revision: 8 }, { history })), []);
    // 失敗の後に書き直した文は、まだ届いていない。
    store.edit('task-a', 'revise', { note: '負の在庫も対象です' });
    assert.deepEqual(kinds(detail({ revision: 8 }, { history })), ['revise']);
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

describe('差分を承認する前の注意', () => {
  const notes = (view: Detail, unsent: UnsentEntry[] = []) =>
    renderToStaticMarkup(
      createElement(AcceptanceNotes, { detail: view, unsent, leave: () => assert.fail('描画だけで呼ばれた') }),
    );

  it('当てはまるものがなければ、何も足さない', () => {
    assert.equal(notes(detail()), '');
    const compared = [{ check: 1, rows: [{ input: '1', before: '0', after: '0' }] }];
    const run = { id: 'run-a', candidate_id: 'candidate-a', digest: 'digest-a', scope: '' };
    for (const status of ['same', 'skipped'] as const) {
      const behavior = [{ ...run, status }];
      assert.equal(notes(detail({ behavior }, { comparisons: compared, current_behavior_id: 'run-a' })), '');
    }
  });

  it('取得範囲を絞った依頼だけ、修正の後も、範囲の外は未確認と示す', () => {
    const source_paths = ['src', 'test'];
    const note = '<p>この依頼は取得範囲を絞っています。範囲の外での利用や影響は未確認です。</p>';
    assert.equal(notes(detail({ source_paths })), note);
    const revised = { summary: '変わったファイル 1 件' };
    assert.ok(notes(detail({ source_paths }, { revised })).startsWith(note));
    // 変更範囲だけを絞った依頼では、担当はリポジトリ全体を読める。
    assert.equal(notes(detail({ input: { ...task().input, allowed_paths: ['src'] } })), '');
  });

  it('検証の注意は 3 件まで開いて示し、比較できなかったものも数える', () => {
    const run = { candidate_id: 'candidate-a', digest: 'digest-a', scope: '' };
    const behavior = [
      { ...run, id: 'run-old', status: 'unknown' as const },
      { ...run, id: 'run-a', status: 'no_input' as const },
    ];
    const view = detail(
      { check_notes: ['注意その一', '注意その二'], behavior },
      { comparisons: [{ check: 2 }], current_behavior_id: 'run-a' },
    );
    const html = notes(view);
    const [shown, folded] = html.split('<details');
    assert.match(shown, /検証時の注意.4 件.*注意その一.*注意その二.*検証 2 の動作は/);
    assert.match(folded, /残り 1 件の注意.*操作の比較は「未実施」です/);
    // 以前の候補の比較は、今の差分の注意にしない。
    assert.doesNotMatch(html, /確認できず/);
    // 以前の指摘との比較は専用の注意が伝えるため、二重に数えない。
    const reconsideration = { previous: '前', then: '当時', now: '今', quote: '原文', reason: '理由' };
    assert.match(notes({ ...view, reconsideration }), /検証時の注意.3 件/);
  });

  it('失敗ログに出たテスト行の変更は、場所と元の失敗への入口を示す', () => {
    const edits = [1, 2, 3, 4].map((line) => ({ file: 'test/a.test.ts', line, ref: 'check-4-1' }));
    const html = notes(detail({}, { test_edits: edits }));
    const [shown, folded] = html.split('<details');
    assert.match(shown, /テスト行を 4 件変更しています.*<button[^>]*>test\/a\.test\.ts:1 の元の失敗/);
    assert.doesNotMatch(shown, /a\.test\.ts:4/);
    assert.match(folded, /残り 1 件の変更.*a\.test\.ts:4/);
  });

  it('再承認では直近の指摘と返答だけを示し、変更しなかった理由は開いておく', () => {
    const event = (revision: number, kind: string, text: string) => ({ revision, at: 0, kind, detail: text });
    const history = [event(3, 'revise', '以前の指摘'), event(4, 'candidate', '以前の返答')];
    const asked = event(5, 'revise', '最新の指摘');
    const fixed = event(6, 'candidate', '直した報告');
    const changed = notes(
      detail(
        {},
        {
          history,
          exchange: { asked, latest: fixed },
          revised: { summary: '変わったファイル 1 件', changed: ['src/a.ts'] },
        },
      ),
    );
    assert.match(changed, /変わったファイル 1 件.*<details>.*r5.最新の指摘.*直した報告.*src\/a\.ts/);
    assert.doesNotMatch(changed, /以前の指摘|以前の返答|起点/);
    const repaired = notes(
      detail(
        {},
        {
          exchange: { asked, first: fixed, latest: event(9, 'candidate', '検証だけの直し') },
          revised: { summary: '変わったファイル 1 件' },
        },
      ),
    );
    assert.match(
      repaired,
      /<details open="">.*r6（途中版での返答）.直した報告.*r9.検証だけの直し.*その時の発言です.*承認せずに履歴の/,
    );
    const same = notes(
      detail(
        {},
        {
          exchange: { asked, latest: event(6, 'revise_unchanged', '仕様どおりのため変更しない') },
          revised: { summary: '同じ内容です' },
        },
      ),
    );
    assert.match(same, /同じ内容です.*<details open="">.*仕様どおりのため変更しない/);
    // 止まった修正を続けたときは、短い指示だけで承認しないよう、起点の指摘も開いておく。
    const origin = event(3, 'revise', '土曜は除く');
    const revised = { summary: '変わったファイル 1 件' };
    const continued = notes(detail({}, { exchange: { origin, asked, latest: fixed }, revised }));
    assert.match(
      continued,
      /<details open="">.*起点と最新の指摘、返答.*r3.土曜は除く.*r5.最新の指摘.*直した報告.*差分全体で確かめて/,
    );
    // 済んだ修正の後に別の作業を始めたときは、指摘を並べず、履歴への入口だけを残す。
    const other = notes(detail({}, { history: [asked, fixed], revised }));
    assert.match(other, /変わったファイル 1 件.*<button[^>]*>承認せずに履歴のやり取りを見る/);
    assert.doesNotMatch(other, /<details|最新の指摘|今回の返答|直した報告/);
  });

  it('変更しなかった返答は、済んだ予定を出さず、担当の説明と今の判断を分けて示す', () => {
    const by = { id: 'u1', name: '山田', source: 'local' };
    const reply =
      '差分は同じです。記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「仕様どおりです」';
    const asked = { revision: 3, at: 0, kind: 'revise', detail: '残数が空欄です', by };
    const latest = { revision: 4, at: 0, kind: 'revise_unchanged', detail: reply };
    const revised = { summary: '同じ内容です' };
    const html = notes(detail({}, { exchange: { asked, latest }, revised }));
    assert.match(
      html,
      /指摘した人.*山田.*残数が空欄です.*差分は同じです。<.*実装担当の説明<.*「仕様どおりです」.*AI の判断<.*合格/,
    );
    assert.doesNotMatch(html, /やり直します/);
    // 返答がなければ、依頼前の判断を今の判断として示さない。
    assert.doesNotMatch(notes(detail({}, { exchange: { asked }, revised })), /AI の判断|合格/);
  });

  it('未送信の入力は送られないことと、使える操作での伝え方を示す', () => {
    const input = { note: '負の在庫は対象外です', question: '', revision: 6 };
    const view = detail({}, { actions: ['accept', 'revise'] });
    const again = notes(view, [{ kind: 'revise', input }]);
    assert.match(again, /送られません.*「修正を依頼」を開き、再利用.*r6 での入力.*負の在庫は対象外です/);
    assert.match(notes(view, [{ kind: 'answer', input }]), /「修正を依頼」に書いてください/);
  });

  it('人の回答で進めた未実施の作業を、版と一緒に示す', () => {
    const answers = {
      'unmet-00000003': { question: '在庫を確かめる', answer: '12 個だった', revision: 4 },
      'decision-00000005': { question: '下限は？', answer: '0 にする', revision: 6 },
    };
    const html = notes(detail({ answers }));
    assert.match(html, /人の回答で進めた作業.1 件.*r4.12 個だった.*在庫を確かめる/);
    assert.doesNotMatch(html, /下限は/);
  });
});

describe('承認の画面の枠', () => {
  const unused = () => assert.fail('描画だけで呼ばれた');
  const asked = { revision: 5, at: 0, kind: 'revise', detail: '受付時間を直す\n土曜は除く' };
  const session = {
    api: fakeApi(async () => ({})).api,
    detail: detail({}, { exchange: { asked }, revised: { summary: '変わったファイル 1 件' } }),
    busy: true,
    run: unused,
    settle: unused,
    refresh: unused,
    close: unused,
    leave: unused,
  };
  const html = renderToStaticMarkup(createElement(Dialog, null, createElement(AcceptDialog, { session })));

  it('本文だけをスクロールさせ、操作のボタンは本文の外に置く', () => {
    const parts = html.match(
      /<div class="[^"]*\boverflow-y-auto\b[^"]*"><fieldset([^>]*)>(.*)<\/fieldset><\/div>(.*)$/s,
    );
    assert.ok(parts, 'スクロールする本文が見つからない');
    const [, field, body, after] = parts;
    // 送信中は入力を止める。止める枠そのものはスクロールさせない。
    assert.match(field, /disabled=""/);
    assert.doesNotMatch(field, /overflow/);
    assert.match(body, /土曜は除く.*承認せずに履歴のやり取りを見る/s);
    assert.doesNotMatch(body, /type="submit"|戻る/);
    assert.match(after, /戻る.*type="submit"/s);
  });

  it('見出しと本文を横に並べるのは、広い画面だけにする', () => {
    const list = html.match(/<dl class="([^"]*)"/)?.[1].split(' ') ?? [];
    assert.ok(list.includes('grid-cols-1'));
    const columns = list.filter((name) => name.includes('grid-cols-['));
    assert.deepEqual(columns, ['sm:grid-cols-[auto_minmax(0,1fr)]']);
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
