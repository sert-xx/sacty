import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { rulesTitle } from '@/features/detail/context';
import { amountText, attemptRows, costOverview } from '@/features/detail/cost';
import { History } from '@/features/detail/history';
import { type Fact, stamp } from '@/features/detail/model';
import { NavigationProvider } from '@/features/detail/parts';
import { Conditions, Working } from '@/features/detail/progress';
import { setLanguage } from '@/lib/locale';
import type { AttemptRecord, CostSummary, Detail, Task, UsageRecord } from '@/lib/types';

const JAPANESE = /[\u3000-\u9fff\uff00-\uffef]/;

function inEnglish<T>(run: () => T): T {
  setLanguage('en');
  try {
    return run();
  } finally {
    setLanguage('ja');
  }
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 5,
    state: 'running',
    stage: 'verify',
    input: {
      project: 'sample',
      title: 'Fix the stock count',
      request: '',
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
    agent_names: { decide: 'judge' },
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

const nothing = () => undefined;

const conditions = (value: Task): string =>
  renderToStaticMarkup(
    createElement(Conditions, { task: value, backend: 'Docker', copyId: nothing, openContext: nothing }),
  );

const survey = { commit: 'c', files: 3, bytes: 9, tests: 1, candidates: ['web', 'light'] };
/** 受付の直後の記録。名前は先頭の候補、イメージは選ぶ工程を動かすもので、どちらも選んだ結果ではない。 */
const undecided = { name: 'web', image: 'worker:1', reason: '候補から選びます', survey };

test('作業環境を選ぶ段階では、先頭の候補を決まった環境に見せず、選んだ後は名前を示す', () => {
  // 選べずに止まった後や、選ぶ前に取り消した後も、決まってはいない。
  for (const state of ['running', 'blocked', 'canceled'] as const) {
    const choosing = task({ state, stage: 'choose', environment: undecided });
    const html = conditions(choosing);
    assert.match(html, /実行先<\/dt><dd[^>]*>Docker<\/dd>/, state);
    assert.match(html, /作業環境<\/dt><dd[^>]*>未選択（候補: web、light）<\/dd>/, state);
    const english = inEnglish(() => conditions(choosing));
    assert.match(english, /Environment<\/dt><dd[^>]*>Not selected \(candidates: web, light\)<\/dd>/, state);
  }

  const chosen = { ...undecided, image: 'light:1', name: 'light', method: 'agent' as const };
  const html = conditions(task({ stage: 'implement', environment: chosen }));
  assert.match(html, /作業環境<\/dt><dd[^>]*>light<\/dd>/);
  assert.doesNotMatch(html, /未選択|候補/);
  // 環境を使わない依頼に、選んでいないという状態を作らない。
  assert.doesNotMatch(conditions(task()), /作業環境<\/dt>/);
});

test('作業環境と一緒に選ぶ規約も、決まるまでは固定したように見せない', () => {
  const choosing = task({ stage: 'choose', environment: undecided });
  const html = conditions(choosing);
  assert.match(html, /仮の規約を見る（shared）.*規約は、作業環境と一緒に決まります/);
  assert.doesNotMatch(html, /固定した規約を見る/);

  // 登録したプロジェクトの規約は、どの候補でも同じ。
  const definition = { url: 'https://github.com/example/context.git', commit: 'c'.repeat(40), digest: 'd' };
  for (const settled of [
    { ...choosing, definition },
    { ...choosing, stage: 'implement' as const },
  ]) {
    assert.match(conditions(settled), /固定した規約を見る/);
    assert.doesNotMatch(conditions(settled), /仮の規約/);
    // 開いた規約の題名も、開くボタンと同じ扱いにする。
    assert.equal(rulesTitle(settled), '受付時に固定した規約 · shared');
    assert.equal(
      inEnglish(() => rulesTitle(settled)),
      'Rules pinned when the task was accepted · shared',
    );
  }

  // 選べずに止まった後や、選ぶ前に取り消した後も、固定した規約とは示さない。
  for (const state of ['running', 'blocked', 'canceled'] as const) {
    const open = { ...choosing, state };
    assert.equal(rulesTitle(open), '仮の規約（未決定） · shared', state);
    inEnglish(() => {
      assert.equal(rulesTitle(open), 'Provisional rules (not decided yet) · shared', state);
      assert.match(
        conditions(open),
        /View the provisional rules \(shared\).*settled together with the environment/,
        state,
      );
    });
  }
});

test('進み方と実行条件は、名前や版を変えずに英語で読める', () => {
  const environment = { ...undecided, method: 'rule' as const };
  const running = task({ environment, reworks: 1, base_image: { reference: 'worker:1', id: 'sha256:1' } });
  inEnglish(() => {
    const html = conditions(running);
    assert.doesNotMatch(html, JAPANESE);
    for (const part of ['main · aaaaaaaa', '1 of 2', 'View the pinned rules (shared)', 'worker:1'])
      assert.ok(html.includes(part), part);
    // 支援技術が、工程の名前と状態を 1 語につなげて読まないようにする。
    assert.match(html, /Verification<span class="sr-only">: In progress<\/span>/);

    const working = renderToStaticMarkup(createElement(Working, { task: running }));
    assert.match(working, /Running verification.*Step 2 of 5 \(Verification\)\. Work continues/);
  });
});

const tokens = { input: 6_000, cache_read: 3_000, cache_write_short: 1_000, output: 1_000 };
const first: AttemptRecord = {
  id: 'a',
  revision: 3,
  stage: 'observe',
  lens: 'scope',
  agent: { provider: 'codex', model: 'model-a', auth: 'api-key' },
  started: 0,
  code: 'provider_quota',
  usage: {
    status: 'reported',
    models: [{ tokens, priced_as: 'model-a', usd: 0.0102, gaps: ['count'] }],
    usd: 0.0102,
    partial: true,
    edition: 'e1',
  },
};
const second: AttemptRecord = {
  ...first,
  id: 'b',
  stage: 'implement',
  lens: undefined,
  part: 2,
  agent: { provider: 'claude', model: 'model-b', auth: 'subscription' },
  code: undefined,
  usage: { status: 'unreported' },
};
const terms = '地域料金を含まない';
const cost: CostSummary = {
  attempts: 2,
  usd: 0.01239,
  unknown: 1,
  partial: 1,
  subscription: 1,
  reported_usd: 0,
  reported: 1,
  editions: [
    {
      name: 'e1',
      sources: [{ provider: 'codex', url: 'https://example.com/pricing', confirmed: '2026-01-02', terms }],
    },
  ],
};
const recorded = (attempts: AttemptRecord[]): Detail => ({
  task: task({ attempts }),
  cost,
  history: [],
  actions: [],
  decision: { verdict: 'pending' },
});
const value = (facts: readonly Fact[], name: string): string | undefined => new Map(facts).get(name);

test('英語の費用でも、下限、不明、0、換算額と見積額を区別し、トークンの数を回数に見せない', () => {
  inEnglish(() => {
    assert.equal(amountText({ usd: 0.01239, partial: true }), 'At least $0.0123');
    assert.equal(amountText({}), 'Amount unknown');
    assert.equal(amountText({ usd: 0 }), '$0');

    const { facts, notes } = costOverview(recorded([first, second]));
    assert.deepEqual(facts, [
      ['Standard API equivalent (subtotal of known amounts)', 'At least $0.0123 (1 unknown, 1 partial)'],
      ['Agents', 'Codex: 1 attempt, Claude Code: 1 attempt'],
      ['CLI estimate', '$0 (reported by 1 attempt; not added to the amount above)'],
    ]);
    assert.match(notes[0], /not billed amounts/);
    assert.match(notes[1], /1 attempt covered by a subscription/);

    const [latest, earlier] = attemptRows([first, second]);
    assert.deepEqual([latest.work, latest.outcome.label], ['Implementation (part 2)', 'Adopted']);
    assert.deepEqual(
      [earlier.work, earlier.agent, earlier.outcome.label],
      ['Observation (Delegated scope)', 'Codex · model-a (specified)', 'Not adopted · Usage limit reached'],
    );
    assert.equal(value(earlier.facts, 'Started'), stamp(0));
    assert.equal(value(earlier.models[0], 'Cache read tokens'), '3,000');
    assert.equal(value(earlier.models[0], 'Cache write tokens (30 minutes)'), '1,000');
    assert.equal(value(earlier.models[0], 'Cache write tokens (12 hours)'), 'Not reported');
  });
  // 固定の表が、先に使った言語のまま残らない。
  assert.equal(attemptRows([first])[0].work, '観測（委任範囲）');
});

test('内訳がない理由と金額の不足は、どれも英語にする', () => {
  const statuses: UsageRecord['status'][] = ['undetailed', 'unreported', 'unobserved', 'unstarted'];
  const gaps = ['basis', 'model', 'count', 'rate', 'cache_lifetime', 'long_context'] as const;
  const usages: UsageRecord[] = [
    ...statuses.map((status) => ({ status })),
    { status: 'reported', models: [{ model: 'mixed:model-a/private-model', tokens, gaps: [...gaps] }] },
    { status: 'reported', models: [{ model: 'other', tokens, cache_write: 9, reasoning: 5 }] },
  ];
  for (const usage of usages) {
    const rows = inEnglish(() => attemptRows([{ ...first, usage }]));
    assert.doesNotMatch(JSON.stringify(rows), JAPANESE, JSON.stringify(usage));
  }
});

test('履歴を英語にしても、記録された文と出典の条件は元のまま残す', () => {
  const report = '元から 0 と表示します';
  const reply = `差分は同じです。記録済みの検証結果を使い、AI の判断をやり直します。実装担当の説明「${report}」`;
  const history = [
    { revision: 1, at: 0, kind: 'created', detail: '依頼を受け付けました' },
    { revision: 2, at: 0, kind: 'workspace', detail: '実行環境に固定しました' },
    { revision: 3, at: 0, kind: 'revise_unchanged', detail: reply },
  ];
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const view = { ...recorded([first, second]), history };
  const html = inEnglish(() =>
    renderToStaticMarkup(
      createElement(NavigationProvider, { value: navigation }, createElement(History, { view })),
    ),
  );
  assert.ok(html.includes(`Explanation from the implementing agent: “${report}”`));
  assert.match(html, /not listed here \(1\).*All execution records \(3\)/);
  assert.match(html, /Checked on 2026-01-02/);

  // 長い文から順に除き、残りが画面の文だけになるようにする。
  let rest = html;
  for (const text of [reply, '差分は同じです。', report, history[0].detail, history[1].detail, terms]) {
    assert.ok(rest.includes(text), text);
    rest = rest.replaceAll(text, '');
  }
  assert.doesNotMatch(rest, JAPANESE);
});
