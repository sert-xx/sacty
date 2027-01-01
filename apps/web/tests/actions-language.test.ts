import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Dialog } from '@/components/ui/dialog';
import { TaskActions } from '@/features/actions';
import { AcceptDialog } from '@/features/actions/accept-dialog';
import { ActionForm, type ActionSession } from '@/features/actions/action-form';
import { ApproveDialog } from '@/features/actions/approve-dialog';
import {
  actionLabel,
  arrangeActions,
  availableActions,
  footerNote,
  keptQuestion,
  redirectModes,
} from '@/features/actions/available';
import { AmendDialog, RedirectDialog } from '@/features/actions/change-dialogs';
import { CancelDialog, PublishDialog, RetryDialog } from '@/features/actions/confirm-dialogs';
import { DirectionDialog } from '@/features/actions/direction-dialog';
import {
  ACTION_LABELS,
  BASES,
  INTENTS,
  LENSES,
  resultMessage,
  STAGES,
  SYNC_LABEL,
} from '@/features/actions/labels';
import {
  describeFailure,
  formNotes,
  InputError,
  NOTE_MISSING,
  sendDirection,
  StaleTaskError,
} from '@/features/actions/request';
import { WithdrawalsNote } from '@/features/actions/review-notes';
import { UnsentStore, unsentFor } from '@/features/actions/unsent';
import type { Api } from '@/lib/api';
import { setLanguage } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { ActionKind, Catalog, Detail, Task } from '@/lib/types';

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-a',
  revision: 7,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: 'Fix the remaining count',
    request: 'Never show a count below 0',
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
    summary: 'Added a lower limit',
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

const unused = () => assert.fail('描画だけで呼ばれた');
const silent = (): Api => ({ get: unused, post: unused, text: unused });
const sessionOf = (view: Detail): ActionSession => ({
  api: silent(),
  detail: view,
  busy: false,
  run: unused,
  settle: unused,
  refresh: unused,
  close: unused,
  leave: unused,
});
const render = (element: ReactElement) => renderToStaticMarkup(createElement(Dialog, null, element));

function inEnglish<T>(work: () => T): T {
  setLanguage('en');
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

/** 和文の文字と記号。入力をすべて英語にした表示に残っていれば、訳し忘れている。 */
const JAPANESE = /[\u3000-\u30ff\u4e00-\u9fff\uff01-\uff60]+/;
function assertEnglish(shown: string, name = shown) {
  assert.notEqual(shown, '', name);
  assert.equal(JAPANESE.exec(shown)?.[0], undefined, name);
}

const PULL = 'https://github.com/example/shop/pull/7';
const withdrawal = (item: number) => ({
  decision: 2,
  digest: 'digest-a',
  from: 1,
  item,
  example: 'Count is -1',
  expected: 'Count is 0',
  basis: 'explicit' as const,
  source: 'Never show a count below 0',
  amended: true,
  reason: 'Already handled',
});

describe('言語で変わる言葉と、変わらない判定', () => {
  it('表を引くたびに今の言語で読み、値の一覧は変えない', () => {
    const tables: Readonly<Record<string, string>>[] = [ACTION_LABELS, BASES, INTENTS, LENSES, STAGES];
    const keys = () => tables.map((table) => Object.keys(table));
    const before = keys();
    assert.equal(ACTION_LABELS.accept, '差分を承認');
    inEnglish(() => {
      assert.equal(ACTION_LABELS.accept, 'Approve changes');
      for (const name of tables.flatMap((table) => Object.values(table))) assertEnglish(name);
      assert.deepEqual(keys(), before);
      assert.equal(lookup(STAGES, 'constructor'), undefined);
      // ほかの画面の文にも、同じ操作名を埋め込む。
      assert.equal(`“${SYNC_LABEL}”`, '“Check merge status”');
    });
    assert.equal(ACTION_LABELS.accept, '差分を承認');
    assert.equal(`「${SYNC_LABEL}」`, '「マージ状態を確認」');
  });

  it('状態の説明と操作の結果を英語で示し、文の間に空白を入れる', () => {
    const states: Task['state'][] = [
      'delivered',
      'ready',
      'approved',
      'proposal',
      'blocked',
      'paused',
      'canceled',
      'published',
      'publishing',
      'running',
      'queued',
      'stopping',
      'cleaning',
    ];
    const outputs = [{ ref: 'task-a@3', kind: 'trial' as const, digest: 'd', title: 'Trial', withdrawn: true }];
    const open: Partial<Task> = { pr_first: true, state: 'published', pr_head: 'commit-a', pr_status: 'open' };
    inEnglish(() => {
      for (const state of states) assertEnglish(footerNote(task({ state })), state);
      for (const kind of Object.keys(ACTION_LABELS) as ActionKind[]) assertEnglish(resultMessage(kind), kind);
      assert.equal(footerNote(task({ state: 'running', stage: 'verify' })), 'Verification is in progress');
      const unknown = task({ state: 'running', stage: 'audit' as Task['stage'] });
      assert.equal(footerNote(unknown), 'Work is in progress');
      assert.equal(footerNote(task({ ...open, outputs })), 'Do not merge this PR. Sharing is stopped');
      assert.equal(actionLabel('reconcile', task(open)), 'Check merge status');
    });
  });

  it('使える操作、並べ方、訂正先の初期値は、どちらの言語でも同じにする', () => {
    const actions: ActionKind[] = ['accept', 'revise', 'amend', 'cancel', 'reconcile', 'publish'];
    const views = [
      detail({}, { actions }),
      detail({ pr_first: true }, { actions }),
      detail({ state: 'published', pr_first: true, published_url: PULL }, { actions }),
      detail({ preference: 'epic', notes_only: true }, { actions: ['redirect'] }),
      detail({}, { actions, source_warning: 'unavailable' }),
    ];
    const judge = () =>
      views.map((view) => {
        const names = availableActions(view, true);
        return [names, arrangeActions(names, view.task), redirectModes(view.task)];
      });
    assert.deepEqual(inEnglish(judge), judge());
  });
});

describe('英語の画面', () => {
  const brief = {
    goal: 'Keep the count at 0 or more',
    criteria: ['Show 0 when oversold'],
    approach: ['Add a lower limit'],
    excludes: [],
    question: 'Should it also apply on Saturdays?',
  };
  const items = [{ feature: 'Stock system', reason: 'The latest count', done: '', remaining: 'Count shelf A' }];
  const unmet = { id: 'attempt-a', stage: 'decide' as const, items };
  const judgment = { verdict: 'pass' as const, action: '', responses: [] };
  const record = { id: 'd', candidate_id: 'c', digest: 'digest-a', inputs: '', reports: {}, judgment };
  const feedback = [{ revision: 6, ref: 'decision-1', mode: 'reject' as const, reason: 'Not enough' }];
  const definition = { url: 'https://github.com/example/shop', commit: 'c', digest: 'd' };
  const issued: Partial<Task> = { pr_first: true, github: 'example/shop', published_url: PULL };
  const reconsideration = { previous: 'fix', then: '-1', now: '-1', quote: 'below 0', reason: 'Same value' };
  const withdrawn = [1, 2, 3, 4].map(withdrawal);

  const dialogs: [name: string, view: Detail, dialog: (session: ActionSession) => ReactElement][] = [
    [
      'revise',
      detail(
        { ...issued, state: 'approved', decisions: [record], feedback, revision_paths: ['src/a.ts'] },
        { decision: { verdict: 'unsure', questions: ['scope'] } },
      ),
      (session) => createElement(DirectionDialog, { kind: 'revise', session }),
    ],
    [
      'answer',
      detail({ state: 'blocked', unmet }),
      (session) => createElement(DirectionDialog, { kind: 'answer', session }),
    ],
    [
      'answer without an owner',
      detail({ agent_names: {} }, { decision: { verdict: 'unsure', questions: ['scope'] } }),
      (session) => createElement(DirectionDialog, { kind: 'answer', session }),
    ],
    ['replan', detail(), (session) => createElement(DirectionDialog, { kind: 'replan', session })],
    [
      'amend',
      detail(
        { state: 'approved', checked: 'digest-a' },
        {
          criteria: brief.criteria,
          comparisons: [{ check: 1, rows: [{ input: '3', before: '-1', after: '' }] }],
        },
      ),
      (session) => createElement(AmendDialog, { session }),
    ],
    [
      'amend after unmet work',
      detail({ state: 'blocked', unmet }, { criteria: brief.criteria }),
      (session) => createElement(AmendDialog, { session }),
    ],
    ['redirect', detail({ definition }), (session) => createElement(RedirectDialog, { session })],
    [
      'approve',
      detail({ ...issued, published_url: undefined, state: 'proposal', brief }),
      (session) => createElement(ApproveDialog, { session }),
    ],
    ...(['observe', 'decide', 'choose', 'implement'] as const).map(
      (stage): [string, Detail, (session: ActionSession) => ReactElement] => [
        `retry ${stage}`,
        detail({ state: 'blocked', stage }),
        (session) => createElement(RetryDialog, { session }),
      ],
    ),
    [
      'cancel',
      detail({ ...issued, pr_previous: 'commit-a', problem: { code: 'previous_merged', message: 'Merged' } }),
      (session) => createElement(CancelDialog, { session }),
    ],
    [
      'publish',
      detail({ ...issued, pr_previous: 'commit-a' }, { withdrawn }),
      (session) => createElement(PublishDialog, { kind: 'publish', session }),
    ],
    [
      'reconcile',
      detail({ state: 'publishing', github: 'example/shop' }),
      (session) => createElement(PublishDialog, { kind: 'reconcile', session }),
    ],
    [
      'accept',
      detail({ decisions: [record] }, { judgment, reconsideration, withdrawn }),
      (session) => createElement(AcceptDialog, { session }),
    ],
  ];

  it('どの操作の画面にも、訳し忘れた言葉を残さない', () => {
    for (const [name, view, dialog] of dialogs)
      assertEnglish(
        inEnglish(() => render(dialog(sessionOf(view)))),
        name,
      );
  });

  it('下の操作の欄を、支援技術向けの名前まで英語にする', () => {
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
    const props = { api: silent(), catalog, notify: unused, refresh: unused, select: unused, onNew: unused };
    const view = detail({}, { actions: ['accept', 'revise', 'amend', 'cancel'] });
    const html = inEnglish(() =>
      renderToStaticMarkup(
        createElement(TaskActions, { ...props, detail: view, navigation: { current: null } }),
      ),
    );
    assertEnglish(html, 'footer');
    assert.match(
      html,
      /aria-label="Task actions".*More actions.*Request changes.*Save patch.*Approve changes/s,
    );
  });

  it('版が進んで送れない理由も、警告として英語で伝える', () => {
    const html = inEnglish(() =>
      render(
        createElement(ActionForm, {
          session: sessionOf(detail({ revision: 8 }, { actions: ['revise'] })),
          opened: detail(),
          kind: 'revise',
          title: 'Send',
          keepsInput: true,
          send: unused,
          children: null,
        }),
      ),
    );
    assertEnglish(html, 'stale');
    assert.match(html, /role="alert".*You cannot submit it as shown here\. Your text is kept\./s);
    assert.match(html, /aria-disabled="true"/);
  });

  it('件数に合わせて、単数と複数を使い分ける', () => {
    const note = (count: number) => {
      const rows = Array.from({ length: count }, (_, index) => withdrawal(index + 1));
      const view = detail({}, { withdrawn: rows });
      return inEnglish(() => renderToStaticMarkup(createElement(WithdrawalsNote, { detail: view })));
    };
    assert.match(note(1), /: 1 issue</);
    assert.match(note(4), /: 4 issues<.*>1 more withdrawal</s);
    assert.match(note(5), />2 more withdrawals</);
  });
});

describe('言語を替えた後の入力', () => {
  const items = [{ feature: '在庫システム', reason: '最新の数', done: '', remaining: '棚 A を数える' }];
  const unmet = { id: 'attempt-a', stage: 'decide' as const, items };
  const stopped = (revision: number) => detail({ state: 'blocked', revision, unmet }, { actions: ['answer'] });

  it('残した文章と質問の原文は変えず、画面が付けた言葉だけを今の言語で読む', () => {
    const session = sessionOf(stopped(8));
    const question = keptQuestion('answer', stopped(7));
    const kept = { note: '棚 A は 12 個', question, revision: 7, draft: true as const };
    unsentFor(session.api).keep('task-a', 'answer', kept);
    const show = () => render(createElement(DirectionDialog, { kind: 'answer', session }));
    assert.match(show(), /入力時の質問.*未実施の作業: 「在庫システム」棚 A を数える/s);
    const html = inEnglish(show);
    assert.match(html, /r7 to r8.*Your draft.*棚 A は 12 個.*Work not done: “在庫システム” 棚 A を数える/s);
    assert.match(html, /Back.*Discard.*Reuse/s);
    assert.equal(unsentFor(session.api).get('task-a', 'answer'), kept);
  });

  it('出したままの失敗の案内を今の言語で読み、サーバーの説明は原文のまま示す', () => {
    const missing = { cause: new InputError(NOTE_MISSING), kept: true };
    const refused = Object.assign(new Error('権限がありません。'), { status: 400 });
    const stale = new StaleTaskError();
    assert.deepEqual(formNotes(missing, false, true, true), ['内容を入力してください。']);
    inEnglish(() => {
      assert.deepEqual(formNotes(missing, false, true, true), ['Enter your message.']);
      assert.match(describeFailure(stale, false), /nothing was sent\. Check the latest status\.$/);
      assert.equal(describeFailure(refused, true), '権限がありません。');
      const conflict = Object.assign(new Error('Already updated'), { status: 409 });
      assert.equal(describeFailure(conflict, false), 'Already updated. Check the latest status.');
      assertEnglish(describeFailure(new TypeError('failed'), true));
      assertEnglish(describeFailure(new TypeError('failed'), true, false));
    });
  });

  it('サーバーに送る内容は、どちらの言語でも同じにする', async () => {
    const send = async () => {
      const sent: unknown[] = [];
      const api: Api = {
        ...silent(),
        post: async <T>(path: string, body: unknown): Promise<T> => {
          sent.push([path, JSON.parse(JSON.stringify(body))]);
          return { id: 'task-a', revision: 8 } as T;
        },
      };
      const view = stopped(7);
      await sendDirection({
        api,
        store: new UnsentStore(),
        opened: view.task,
        live: view.task,
        kind: 'answer',
        question: keptQuestion('answer', view),
        input: { note: '棚 A は 12 個' },
      });
      return sent;
    };
    const japanese = await send();
    assert.deepEqual(japanese, [
      ['/api/tasks/task-a/actions', { kind: 'answer', note: '棚 A は 12 個', revision: 7 }],
    ]);
    setLanguage('en');
    try {
      assert.deepEqual(await send(), japanese);
    } finally {
      setLanguage('ja');
    }
  });
});
