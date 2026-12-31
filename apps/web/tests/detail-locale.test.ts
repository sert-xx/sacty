import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { attention, decisionLead, outcomes } from '@/features/detail/focus';
import { Header } from '@/features/detail/header';
import { messageOf } from '@/features/detail/load';
import {
  checkStatus,
  creatorLabel,
  environmentOf,
  eventText,
  exchangeNote,
  findingSummary,
  fixedFacts,
  followUpFacts,
  operatorLabel,
  pipeline,
  preparationNote,
  reportGroups,
  selectionFacts,
  stamp,
  tabsFor,
  taskStatus,
  unmetAnswers,
} from '@/features/detail/model';
import { Overview } from '@/features/detail/overview';
import { LoadStatus, NavigationProvider } from '@/features/detail/parts';
import { ApiError } from '@/lib/api';
import { setLanguage, text } from '@/lib/locale';
import type { Candidate, Catalog, Check, Detail, Judgment, Task } from '@/lib/types';

/** 和文の文字と、全角の空白、句読点、括弧。 */
const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

function inEnglish<T>(run: () => T): T {
  setLanguage('en');
  try {
    return run();
  } finally {
    setLanguage('ja');
  }
}

const candidate: Candidate = {
  id: 'v1',
  digest: 'digest-1',
  paths: ['src/stock.mjs', 'src/view.mjs'],
  added: 1,
  deleted: 1,
  summary: 'Added a lower limit.',
};

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 5,
    state: 'ready',
    stage: 'decide',
    input: {
      project: 'sample',
      title: 'Fix the stock display',
      request: 'Show stock per shelf',
      mode: 'quick',
      context: 'shared',
      backend: 'local',
      lenses: [],
    },
    created: 0,
    updated: 0,
    base: 'a'.repeat(40),
    branch: 'main',
    demo: false,
    excluded: 0,
    agent_names: { implement: 'writer', observe: 'observer', decide: 'judge' },
    context_digest: 'c'.repeat(64),
    reworks: 0,
    max_reworks: 2,
    retries: 0,
    runs: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...overrides,
  };
}

function detail(overrides: Partial<Detail> = {}): Detail {
  return { task: task(), history: [], actions: [], decision: { verdict: 'pending' }, ...overrides };
}

const check = (exit: number): Check => ({
  command: ['node', '--test'],
  exit,
  output: '',
  truncated: false,
  duration_ms: 10,
});

const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };

function overview(view: Detail): string {
  const nothing = () => undefined;
  const catalog: Catalog = {
    projects: {},
    backends: { local: { kind: 'docker', demo: false } },
    context: 'shared',
    backend: 'local',
    concurrency: 1,
    max_reworks: 2,
    orchestrator: 'judge',
    manage: false,
    git_profiles: [],
  };
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  return renderToStaticMarkup(
    createElement(
      NavigationProvider,
      { value: navigation },
      createElement(Overview, { view, catalog, onNew: nothing }),
    ),
  );
}

test('タブ、状況、工程の名前は切り替えた言語に追従し、識別子と選べる条件は変わらない', () => {
  const view = detail();
  const names = () => tabsFor(view).map(({ label }) => label);
  const shape = () => tabsFor(view).map(({ id, count, disabled }) => [id, count, disabled]);
  const before = { names: names(), shape: shape(), steps: pipeline(view.task).map(({ id }) => id) };
  inEnglish(() => {
    assert.deepEqual(names(), ['Overview', 'Diff', 'Checks and decisions', 'History', 'Related information']);
    assert.deepEqual(shape(), before.shape);
    assert.deepEqual(
      pipeline(view.task).map(({ id }) => id),
      before.steps,
    );
    for (const { label, state } of pipeline(view.task)) assert.doesNotMatch(label + state, japanese);
    assert.equal(taskStatus(view.task).label, 'Review changes');
    // この画面が知らない状態は、どちらの言語でも値のまま示す。
    const unknown = task({ state: 'archived' as Task['state'] });
    assert.equal(taskStatus(unknown).label, 'archived');
  });
  assert.deepEqual(names(), before.names);
  assert.equal(taskStatus(view.task).label, '差分を確認');
});

test('英語でも、人の名前と識別子を変えず、記録がない人を補わない', () => {
  inEnglish(() => {
    assert.equal(creatorLabel(person), 'Created by 山田 (01234567)');
    assert.equal(creatorLabel(undefined), 'Creator not recorded');
    assert.equal(operatorLabel({ by: person }), 'Done by 山田 (01234567)');
    assert.equal(operatorLabel({ by: null }), 'No record of who did this');
    assert.equal(operatorLabel({}), null);
    assert.match(stamp(0), /^(Jan|Dec) \d+\D+\d{2}:\d{2}$/);
  });
});

test('保存された日本語との照合は英語でも同じ結果になり、原文を訳さない', () => {
  const summary = '「0」は仕様です。';
  const detailText = `差分は同じです。記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「${summary}」`;
  const event = { revision: 6, at: 0, kind: 'revise_unchanged', detail: detailText };
  const expected = eventText(event);
  const asked = { revision: 4, at: 0, kind: 'revise', detail: '残数が空欄です', by: person };
  const facts = (question: string) => {
    const answers = { 'direction-00000003': { question, answer: '単位も表示する', revision: 4 } };
    const value = task({ candidate, answers });
    const view = detail({
      task: value,
      exchange: { asked, latest: event },
      revised: { summary: '', changed: ['a.ts', 'b.ts'] },
      decision: { verdict: 'pass' },
    });
    return new Map(followUpFacts(view));
  };
  inEnglish(() => {
    assert.deepEqual(eventText(event), expected);
    // 質問ではない見出しは、英語でも質問として示さない。
    for (const heading of ['修正の依頼', '修正指示'])
      assert.equal(facts(heading).get('Question at that time'), undefined);
    // 見出しの言葉を含むだけの質問は、除かずに原文で示す。
    const similar = '修正の依頼は 1 件ですか';
    assert.equal(facts(similar).get('Question at that time'), similar);
    const shown = facts('単位は必要ですか');
    assert.equal(shown.get('Question at that time'), '単位は必要ですか');
    assert.equal(shown.get('Requested by'), '山田 (01234567)');
    assert.equal(shown.get('Latest change request'), 'r4 · 残数が空欄です');
    assert.equal(shown.get('Explanation from the implementing agent'), `“${summary}”`);
    assert.equal(shown.get('Changed files'), 'a.ts, b.ts');
    assert.equal(shown.get('AI decision'), 'Passed');
    assert.doesNotMatch([...shown.keys()].join(), japanese);
    // 返答がない間は、以前の合格を今の判断として示さない。
    const waiting = detail({ exchange: { asked }, decision: { verdict: 'pass' } });
    assert.deepEqual(followUpFacts(waiting).at(-1), ['AI decision', 'Not decided yet']);
    const origin = { ...asked, revision: 2 };
    assert.doesNotMatch(exchangeNote({ origin, asked, first: event, latest: event }), japanese);
  });
});

test('英語の案内は、止まった理由ごとに、使える操作だけを同じ名前で示す', () => {
  const codes = ['revoked', 'auth', 'environment', 'planning_question', 'needs_check', 'unsure', 'timeout'];
  const judgment: Judgment = { verdict: 'unsure', action: 'What is the lower limit?', responses: [] };
  inEnglish(() => {
    for (const code of codes) {
      const stopped = task({ state: 'blocked', problem: { code, message: 'Stopped.' } });
      const notice = attention(detail({ task: stopped, actions: ['retry'] })) ?? assert.fail(code);
      assert.doesNotMatch([notice.title, notice.body, notice.evidence].join(), japanese, code);
      const usable = ['revoked', 'auth'].includes(code);
      assert.equal(notice.body.includes('“Retry this step”'), usable, code);
      assert.doesNotMatch(attention(detail({ task: stopped }))?.body ?? '', /Retry this step/);
    }
    // サーバーの文は訳さず、続ける案内との間だけを空ける。
    const refused = task({ state: 'blocked', problem: { code: 'moved', message: '登録を戻す' } });
    assert.match(
      attention(detail({ task: refused, actions: ['retry'] }))?.body ?? '',
      /^登録を戻す。 Once it is restored, /,
    );
    // 英語の文には、和文の句点を足さない。
    for (const code of ['moved', 'auth']) {
      const plain = task({ state: 'blocked', problem: { code, message: 'Sign in again' } });
      const { body } = attention(detail({ task: plain, actions: ['retry'] })) ?? assert.fail(code);
      assert.match(body, /^Sign in again\. (Once|To resume)/, code);
    }

    const unsure = task({ state: 'blocked', candidate, problem: { code: 'unsure', message: 'Check.' } });
    const rows = outcomes(detail({ task: unsure, actions: ['answer', 'revise', 'amend'], judgment }));
    assert.deepEqual(
      rows.map(([name]) => name),
      ['Answer', 'Request changes', 'Change criteria'],
    );
    assert.doesNotMatch(rows.flat().join(), japanese);

    const ready = detail({ task: task({ candidate }), actions: ['accept'] });
    assert.match(decisionLead(ready)?.body ?? '', /does not create or merge a PR/);
    assert.equal(decisionLead(detail({ task: task({ candidate }) })), null);
  });
});

test('検証と報告の要約は、件数と未確認の区別を英語でも保つ', () => {
  const signal = { file: 'decision-2', line: 1, fact: 'Fact', impact: 'Impact', uncertainty: '' };
  const report = {
    lens: 'earlier' as const,
    digest: 'd',
    summary: 'Checked',
    signals: { 'earlier-1': signal },
  };
  const judgment: Judgment = {
    verdict: 'pass',
    action: '',
    responses: [{ ref: 'earlier-1', use: 'dismiss', reason: 'Out of scope' }],
  };
  inEnglish(() => {
    const status = (overrides: Partial<Task>) => checkStatus(task({ candidate, ...overrides }));
    assert.equal(status({}).label, 'Not run');
    const mixed = status({ checks: [check(0), check(1)], checked: candidate.digest });
    assert.deepEqual([mixed.label, mixed.text], ['Failed', '1 of 2 failed']);
    const passed = [check(0), check(0)];
    assert.equal(status({ checks: passed, checked: candidate.digest }).text, 'Ran 2 commands');
    assert.equal(status({ checks: passed, checked: 'digest-0' }).label, 'Not confirmed');

    const groups = reportGroups({ earlier: report }, judgment, false);
    for (const { label, summary } of groups) assert.doesNotMatch(label + summary, japanese);
    const [row] = groups.at(-1)?.rows ?? [];
    // 撤回は、英語でも解消と判断したものと分けて開いておく。
    assert.deepEqual(
      [row.place, row.label, row.tone, row.settled],
      ['Decision 2, fix 1', 'Withdrawn', 'withdrawn', false],
    );
    assert.equal(findingSummary(judgment, ''), 'No findings. Earlier problems – Withdrawn: 1');
  });
});

test('提案、未実施の作業、差分の概要に、訳していない文を残さない', () => {
  const brief = {
    goal: 'Show stock per shelf',
    criteria: ['Show 0 as 0'],
    approach: ['Split the totals'],
    excludes: [],
    question: 'Is the unit pieces?',
  };
  const proposed = task({ state: 'proposal', stage: 'plan', brief });
  const amendments = [{ revision: 4, number: 1, before: 'Show blank', after: 'Show 0 as 0' }];
  const items = [{ feature: 'Stock API', reason: 'Needed', done: 'Read the docs', remaining: 'Call it' }];
  const stopped = task({
    state: 'blocked',
    stage: 'respond',
    problem: { code: 'unmet', message: '' },
    unmet: { id: 'attempt-a', stage: 'respond', items },
    answers: { 'unmet-00000003': { question: 'Stock?', answer: '12', revision: 4 } },
  });
  inEnglish(() => {
    const plan = overview(
      detail({ task: { ...proposed, amendments }, actions: ['approve', 'revise', 'cancel'] }),
    );
    assert.doesNotMatch(plan, japanese);
    for (const part of [
      'Decide whether to start implementation',
      'you need to answer “Question for you” below',
      'What will not change (out of scope)',
      'History of criteria changes · 1',
      'Approve plan',
    ])
      assert.ok(plan.includes(part), part);

    const unmet = overview(detail({ task: stopped, actions: ['answer', 'cancel'] }));
    assert.doesNotMatch(unmet, japanese);
    assert.match(unmet, /Work not done.*Remaining work.*Found so far \(not verified\)/);
    assert.equal(unmetAnswers(stopped)[0].label, 'Answer 1 · r4');

    const changed = overview(detail({ task: task({ candidate }) }));
    assert.match(changed, /Summary of changes.*2 files.*src\/stock\.mjs and 1 more.*View diff/);
  });
});

test('題名、状況、読み込みの案内を訳し、依頼の原文はそのまま示す', () => {
  const titled = task({ demo: true, created_by: person });
  const view = detail({ task: { ...titled, input: { ...titled.input, title: '残数の表示を直す' } } });
  inEnglish(() => {
    const html = renderToStaticMarkup(createElement(Header, { view }));
    assert.match(html, /残数の表示を直す.*Review changes.*Updated .*Demo.*Created by 山田 \(01234567\)/);
    assert.doesNotMatch(html.replace('残数の表示を直す', '').replace('山田', ''), japanese);
    const loading = createElement(LoadStatus, {
      loading: true,
      retry: () => undefined,
      label: 'project rules',
    });
    assert.match(renderToStaticMarkup(loading), /Loading project rules…/);
  });
});

test('表示中の読み込みの失敗は、言語を替えると訳し直し、サーバーの文は変えない', () => {
  const failed = new ApiError(0, text('接続を確認してください。', 'Check your connection.'));
  const refused = new ApiError(404, '見つかりません');
  assert.equal(messageOf(failed), '接続を確認してください。');
  assert.equal(messageOf(undefined), '読み込めませんでした。');
  inEnglish(() => {
    assert.equal(messageOf(failed), 'Check your connection.');
    assert.equal(messageOf(refused), '見つかりません');
    assert.equal(messageOf(undefined), 'Could not load.');
  });
});

const survey = { commit: 'c', files: 3, bytes: 9, tests: 1, candidates: ['node', 'python'] };
// 選ぶ段階の記録。名前は先頭の候補、イメージは選ぶ工程を動かすもの。
const provisional = { name: 'node', image: 'sacty-base:1', reason: '候補から選びます', survey };

test('AI が作業環境を選ぶ間と、選べずに止まった後は、仮の候補とイメージを決まったものとして示さない', () => {
  const choosing = task({ state: 'running', stage: 'choose', environment: provisional });
  const blocked = task({
    ...choosing,
    state: 'blocked',
    problem: { code: 'environment', message: '決められません' },
  });
  for (const [value, title] of [
    [choosing, 'AI が作業環境を選択中 · 未決定'],
    [{ ...choosing, state: 'queued' }, 'AI が作業環境を選択中 · 未決定'],
    [blocked, '作業環境は未決定'],
    [{ ...choosing, state: 'canceled' }, '作業環境は未決定'],
  ] as const) {
    const html = overview(detail({ task: value }));
    assert.ok(html.includes(`>${title}</span>`), title);
    assert.match(html, /選択の状況.*候補から選びます.*候補<\/dt><dd[^>]*>node、python</);
    assert.doesNotMatch(html, /sacty-base:1|選んだ理由|選び方|イメージ|· node/);
  }
  // 以前の記録に AI が選ぶ印だけがあっても、選び終えたとは示さない。
  const marked = { ...choosing, environment: { ...provisional, chosen_by_orchestrator: true } };
  assert.doesNotMatch(overview(detail({ task: marked })), /AI が候補から選択/);
  assert.deepEqual([environmentOf(marked)?.name, environmentOf(marked)?.image], ['', '']);
  assert.equal(environmentOf(task()), undefined);
  inEnglish(() => {
    assert.match(overview(detail({ task: choosing })), /AI is choosing an environment · not decided yet/);
    assert.match(overview(detail({ task: blocked })), /Environment not decided/);
  });
});

test('作業環境が決まった後は、名前、選び方、イメージを示し、記録を書き換えない', () => {
  const chosen = { ...provisional, image: 'node:24', reason: '版が合う', method: 'agent' as const };
  const decided = task({ stage: 'implement', state: 'running', environment: chosen });
  assert.equal(environmentOf(decided), chosen);
  const html = overview(detail({ task: decided }));
  assert.match(html, /未実施） · node.*選び方.*AI が候補から選択.*選んだ理由.*版が合う.*イメージ.*node:24/);
  assert.doesNotMatch(html, /未決定|候補を比べた根拠/);
  inEnglish(() => {
    const needs = [{ tool: 'node', version: '>=24', source: 'package.json' }];
    const facts = selectionFacts({ ...chosen, survey: { ...survey, needs, missing: { python: ['node'] } } });
    assert.deepEqual(facts, [
      ['Required tools', 'node >=24 (package.json)'],
      ['Why python was excluded', 'node'],
    ]);
    assert.doesNotMatch(preparationNote(decided), japanese);
    const image = { reference: 'sacty-base:1', id: `sha256:${'f'.repeat(64)}` };
    assert.deepEqual(fixedFacts({ ...decided, base_image: image }), [['Base environment', 'sacty-base:1']]);
  });
});
