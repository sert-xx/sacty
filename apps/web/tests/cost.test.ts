import assert from 'node:assert/strict';
import test from 'node:test';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  agentNotice,
  amountText,
  attemptRows,
  authNotice,
  costOverview,
  dollars,
  sourceLink,
  usageFacts,
} from '@/features/detail/cost';
import { EvidencePanel } from '@/features/detail/evidence';
import { attention } from '@/features/detail/focus';
import { History } from '@/features/detail/history';
import type { Fact } from '@/features/detail/model';
import { Overview, type OverviewProps } from '@/features/detail/overview';
import { NavigationProvider } from '@/features/detail/parts';
import type { AttemptRecord, Catalog, CostSummary, Detail, Task, UsageRecord, UsedAgent } from '@/lib/types';

const terra: UsedAgent = { provider: 'codex', model: 'gpt-6.1-terra', auth: 'api-key' };
const opus: UsedAgent = { provider: 'claude', model: 'claude-opus-5-6', auth: 'subscription' };

const counts = {
  input: 6_000,
  cache_read: 3_000,
  cache_write_short: 1_000,
  cache_write_long: 0,
  output: 1_000,
};

const first: AttemptRecord = {
  id: 'a',
  revision: 3,
  stage: 'implement',
  agent: terra,
  started: 0,
  code: 'provider_quota',
  usage: {
    status: 'reported',
    models: [{ tokens: counts, priced_as: 'gpt-6.1-terra', overridden: true, usd: 0.0102 }],
    usd: 0.0102,
    edition: 'e1',
  },
};
const second: AttemptRecord = {
  id: 'b',
  revision: 5,
  stage: 'implement',
  agent: opus,
  started: 0,
  usage: {
    status: 'reported',
    models: [{ model: 'claude-opus-5-6', tokens: counts, priced_as: 'claude-opus-5-6', usd: 0.0408 }],
    usd: 0.0408,
    reported_usd: 0,
    edition: 'e1',
  },
};

const source = {
  provider: 'codex' as const,
  url: 'https://example.com/pricing',
  confirmed: '2026-01-02',
  terms: '地域料金を含まない',
};

const summary = (overrides: Partial<CostSummary> = {}): CostSummary => ({
  attempts: 2,
  usd: 0.051,
  unknown: 0,
  partial: 0,
  subscription: 1,
  reported_usd: 0,
  reported: 1,
  editions: [{ name: 'e1', sources: [source] }],
  ...overrides,
});

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 5,
    state: 'ready',
    stage: 'decide',
    input: {
      project: 'sample',
      title: '残数の表示を直す',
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
    runs: 2,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...overrides,
  };
}

function detail(overrides: Partial<Detail> = {}): Detail {
  return { task: task(), history: [], actions: [], decision: { verdict: 'pending' }, ...overrides };
}

const recorded = (attempts: AttemptRecord[], cost: Partial<CostSummary> = {}): Detail =>
  detail({ task: task({ attempts }), cost: summary({ attempts: attempts.length, ...cost }) });

const value = (facts: readonly Fact[], name: string): string | undefined => new Map(facts).get(name);
const withUsage = (usage: UsageRecord, agent = opus): AttemptRecord => ({ ...second, agent, usage });

const catalog: Catalog = {
  projects: {},
  backends: {},
  context: 'shared',
  backend: 'local',
  concurrency: 1,
  max_reworks: 2,
  orchestrator: 'judge',
  manage: false,
  git_profiles: [],
};

function render(component: ComponentType<OverviewProps>, view: Detail): string {
  const nothing = () => undefined;
  const navigation = { openTab: nothing, openArtifact: nothing, openRecord: nothing };
  const shown = createElement(component, { view, catalog, onNew: nothing });
  return renderToStaticMarkup(createElement(NavigationProvider, { value: navigation }, shown));
}

test('0 より大きい額を 0 に丸めず、下限の額を切り上げない', () => {
  const cases: [amount: number, shown: string, atLeast: string][] = [
    [0, '$0', '$0'],
    [0.051, '$0.0510', '$0.0510'],
    [0.0124, '$0.0124', '$0.0124'],
    [0.01239, '$0.0124', '$0.0123'],
    [0.00001, '$0.000010', '$0.000010'],
    [0.000000012, '$0.000000012', '$0.000000012'],
    [1234.56789, '$1,234.5679', '$1,234.5678'],
  ];
  for (const [amount, shown, atLeast] of cases) {
    assert.equal(dollars(amount), shown);
    assert.equal(dollars(amount, true), atLeast);
  }
  assert.equal(amountText({ usd: 0.01239, partial: true }), '$0.0123 以上');
  assert.equal(amountText({ usd: 0 }), '$0');
  assert.equal(amountText({}), '金額不明');
});

test('合計、分かっている分の小計、不明を区別し、CLI の見積額を足さない', () => {
  const facts = (cost: Partial<CostSummary>) => costOverview(recorded([first, second], cost)).facts;
  const whole = '標準 API 相当額';
  assert.equal(value(facts({}), whole), '$0.0510');
  assert.equal(value(facts({}), '担当'), 'Codex 1 件、Claude Code 1 件');
  // 報告された 0 は、報告がないことと区別して残す。
  assert.match(value(facts({}), 'CLI の見積額') ?? '', /^\$0（1 件が報告。上の額には足していません）$/);
  assert.equal(value(facts({ reported_usd: undefined, reported: 0 }), 'CLI の見積額'), undefined);

  const incomplete = facts({ unknown: 1, partial: 2 });
  assert.equal(value(incomplete, whole), undefined);
  assert.equal(
    value(incomplete, `${whole}（分かっている分の小計）`),
    '$0.0510 以上（不明 1 件、一部だけ 2 件）',
  );
  const unknown = facts({ usd: undefined, unknown: 2 });
  assert.equal(value(unknown, whole), '不明（2 件のうち 2 件の金額が分かりません）');
});

test('請求額ではないこと、定額契約、運用者の単価を、当てはまるときだけ添える', () => {
  const notes = (attempts: AttemptRecord[], subscription: number) =>
    costOverview(recorded(attempts, { subscription })).notes.join('\n');
  assert.match(
    notes([first, second], 1),
    /運用者が置き換えた分を含む.*請求額ではありません。\n定額契約の試行 1 件/,
  );
  const plain = notes([second], 0);
  assert.match(plain, /^公開されている標準 API の単価で換算した額で、請求額ではありません。$/);
});

test('試行は新しい順に並べ、終わった順の番号、担当、採否、金額を先に示す', () => {
  const observed: AttemptRecord = { ...second, id: 'c', stage: 'observe', lens: 'scope' };
  const divided: AttemptRecord = { ...second, id: 'd', part: 2 };
  assert.deepEqual(
    attemptRows([first, observed, divided]).map((row) => [row.number, row.work, row.agent, row.outcome.label]),
    [
      [3, '実装（分担 2）', 'Claude Code · claude-opus-5-6', '採用'],
      [2, '観測（委任範囲）', 'Claude Code · claude-opus-5-6', '採用'],
      [1, '実装', 'Codex · gpt-6.1-terra（指定）', '不採用 · 利用上限に到達'],
    ],
  );
  const [row] = attemptRows([first]);
  assert.equal(row.amount, '$0.0102');
  assert.equal(value(row.facts, '担当'), 'Codex（API キー）');
  assert.equal(value(row.facts, 'CLI の見積額'), '報告なし');
  assert.equal(value(row.facts, '料金版'), 'e1');
});

test('CLI 自体の失敗は、符号ではなく、CLI の表示と同じ言葉で示す', () => {
  const cases: [code: string, reason: string][] = [
    ['cli', 'CLI が失敗'],
    ['process', 'CLI を実行できず'],
    ['output_limit', '出力の上限で停止'],
  ];
  for (const [code, reason] of cases)
    assert.equal(attemptRows([{ ...first, code }])[0].outcome.label, `不採用 · ${reason}`);
});

test('報告のないモデル、指定と違うモデル、単価のないモデルを区別する', () => {
  const used = (model: string | undefined, priced_as: string | undefined, agent = opus) => {
    const usage: UsageRecord = { status: 'reported', models: [{ model, priced_as, tokens: counts }] };
    return value(attemptRows([withUsage(usage, agent)])[0].models[0], '使われたモデル');
  };
  assert.equal(used('claude-opus-5-6', 'claude-opus-5-6'), 'claude-opus-5-6');
  // 同じモデルの別名は、違うモデルに見せない。
  assert.equal(used('opus-dated', 'claude-opus-5-6'), 'opus-dated');
  assert.equal(
    used('claude-sonnet-5-6', 'claude-sonnet-5-6'),
    'claude-sonnet-5-6（指定した claude-opus-5-6 とは別の名前）',
  );
  assert.equal(used('other', undefined), 'other（指定した claude-opus-5-6 とは別の名前）');
  assert.equal(used(undefined, 'gpt-6.1-terra', terra), 'CLI の報告なし。指定した gpt-6.1-terra で試算');
  // 単価を選べない理由は「金額の不足」に 1 度だけ出す。
  assert.equal(used(undefined, undefined, { ...terra, model: undefined }), 'CLI の報告なし');
});

/** 番号は、AWS の文書が例に使うもの。 */
const profile = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/sample';

test('どのモデルの額か分からない試行は、目印をそのまま見せず、指定したモデルの額にも見せない', () => {
  const joint = '複数のモデルを使った可能性';
  const hidden = '名前を伏せたモデル';
  const reason = `${hidden}。元の名前はアカウントの情報を含む可能性があります`;
  const unassigned = 'どのモデルの分か分からないため、単価を選べません';
  const unlisted = 'このモデルの単価がありません';
  const cases: [agent: UsedAgent, model: string | undefined, brief: string, full: string, gap: string][] = [
    [terra, undefined, 'gpt-6.1-terra（指定）', 'CLI の報告なし', unassigned],
    [terra, 'mixed', joint, joint, unassigned],
    [terra, 'private-model', hidden, reason, unlisted],
    [opus, 'private-model', hidden, reason, unlisted],
    // 名前を伏せない実行先から届いた場合。
    [opus, profile, hidden, reason, unlisted],
    [opus, 'team/123456789012/model', hidden, reason, unlisted],
  ];
  for (const [list, names] of [
    ['gpt-6.1-terra/gpt-6-luna', 'gpt-6.1-terra、gpt-6-luna'],
    ['gpt-6.1-terra/private-model', `gpt-6.1-terra、${hidden}`],
    // どの / が名前の区切りか分からない。
    ['gpt-6.1-terra/vendor/sample', 'gpt-6.1-terra/vendor/sample'],
  ])
    cases.push([terra, `mixed:${list}`, `${joint}（${names}）`, `${joint}（${names}）`, unassigned]);

  for (const [agent, model, brief, full, gap] of cases) {
    const usage: UsageRecord = { status: 'reported', models: [{ model, tokens: counts, gaps: ['model'] }] };
    const record = withUsage(usage, agent);
    const [row] = attemptRows([record]);
    assert.deepEqual([row.agent.split(' · ')[1], row.amount], [brief, '金額不明'], model);
    const [facts] = row.models;
    assert.equal(value(facts, '使われたモデル'), full);
    assert.equal(value(facts, '標準 API 相当額'), '金額不明');
    assert.equal(value(facts, '金額の不足'), gap);
    const html = render(History, recorded([record], { usd: undefined, unknown: 1 }));
    assert.doesNotMatch(html, /mixed|private-model|arn:|123456789012/);
  }
});

test('CLI が報告した名前は、目印と同じ綴りでもそのまま示す', () => {
  const cases: [agent: UsedAgent, model: string, priced_as?: string][] = [
    [opus, 'mixed'],
    [opus, 'mixed:a/b'],
    [terra, 'mixed-sample'],
    // 単価の表にある名前は、目印ではない。
    [terra, 'mixed:a/b', 'mixed:a/b'],
    [opus, 'private-model', 'private-model'],
  ];
  for (const [agent, model, priced_as] of cases) {
    const usage: UsageRecord = { status: 'reported', models: [{ model, priced_as, tokens: counts }] };
    const [row] = attemptRows([withUsage(usage, agent)]);
    assert.equal(row.agent.split(' · ')[1], model);
    assert.equal(value(row.models[0], '使われたモデル'), `${model}（指定した ${agent.model} とは別の名前）`);
  }
});

test('一部のモデルだけ単価がない試行は、分かる額を残し、どのモデルが足りないかを示す', () => {
  const priced = { model: 'claude-opus-5-6', priced_as: 'claude-opus-5-6', tokens: counts, usd: 0.0496 };
  const usage: UsageRecord = {
    status: 'reported',
    models: [priced, { model: 'private-model', tokens: counts, gaps: ['model'] }],
    usd: 0.0496,
    partial: true,
  };
  const [row] = attemptRows([withUsage(usage)]);
  assert.equal(row.agent, 'Claude Code · claude-opus-5-6、名前を伏せたモデル');
  assert.equal(row.amount, '$0.0496 以上');
  assert.deepEqual(
    row.models.map((facts) => value(facts, '標準 API 相当額')),
    ['$0.0496', '金額不明'],
  );
});

test('使用量は、報告のない件数と 0 を分け、提供元ごとの保持時間と不足の理由を示す', () => {
  const [claude] = attemptRows([second])[0].models;
  assert.equal(value(claude, 'キャッシュの書き込み（5 分）'), '1,000');
  assert.equal(value(claude, 'キャッシュの書き込み（1 時間）'), '0');

  const usage: UsageRecord = {
    status: 'reported',
    models: [
      {
        tokens: { input: 1_000, output: 20 },
        reasoning: 5,
        cache_write: 9,
        gaps: ['count', 'cache_lifetime'],
        usd: 0.001,
      },
    ],
    usd: 0.001,
    partial: true,
  };
  const [row] = attemptRows([withUsage(usage, terra)]);
  assert.equal(row.amount, '$0.0010 以上');
  const [facts] = row.models;
  assert.equal(value(facts, 'キャッシュの読み取り'), '報告なし');
  assert.equal(value(facts, 'キャッシュの書き込み（30 分）'), undefined);
  assert.equal(value(facts, 'キャッシュの書き込み'), '9（保持時間は報告なし）');
  assert.equal(value(facts, '出力'), '20（うち推論 5）');
  assert.match(value(facts, '金額の不足') ?? '', /報告のない使用量.*\n.*保持時間が分からず.*少ない可能性/);
});

test('内訳がない試行は理由を示し、起動しなかった試行だけを 0 にする', () => {
  const row = (usage: UsageRecord, code?: string) => attemptRows([{ ...withUsage(usage), code }])[0];
  const reason = '内訳がない理由';
  const unstarted = row({ status: 'unstarted', usd: 0 }, 'provider_auth');
  assert.deepEqual([unstarted.amount, unstarted.outcome.label], ['$0', '不採用 · 認証を使えず']);
  assert.match(value(unstarted.facts, reason) ?? '', /起動していません/);

  const cases: [UsageRecord['status'], RegExp, string | undefined][] = [
    ['unreported', /報告しませんでした/, '報告なし'],
    ['undetailed', /版をそろえる/, '報告がないか、0 です'],
    ['unobserved', /受け取れないまま/, undefined],
  ];
  for (const [status, expected, estimate] of cases) {
    const shown = row({ status }, 'unknown');
    assert.equal(shown.amount, '金額不明');
    assert.match(value(shown.facts, reason) ?? '', expected);
    assert.equal(value(shown.facts, 'CLI の見積額'), estimate);
  }
  // ほかの試行から写った符号を、AI を使えなかった証拠に見せない。
  assert.equal(row({ status: 'unobserved' }, 'provider_auth').outcome.label, '結果を受け取れず');
});

test('以前の依頼とデモは合計だけを保ち、試行がない依頼を不明や 0 に見せない', () => {
  const usage = { input_tokens: 1_200, output_tokens: 30, reported_usd: 0.00002 };
  assert.deepEqual(usageFacts(detail({ task: task({ usage }) })), [
    ['入出力トークン', '1,200 / 30'],
    ['CLI の見積額', '$0.000020'],
  ]);
  const earlier = render(History, detail({ task: task({ usage }) }));
  assert.match(earlier, /入出力トークン.*1,200 \/ 30.*試行ごとの記録がありません/);
  assert.doesNotMatch(earlier, /標準 API 相当額|試行ごとの明細/);

  const demo = render(History, { ...recorded([first]), task: task({ demo: true, usage, attempts: [first] }) });
  assert.match(demo, /1,200 \/ 30.*デモのため/);
  assert.doesNotMatch(demo, /標準 API 相当額|試行ごとの明細/);

  const empty = recorded([], { usd: undefined, editions: [] });
  assert.deepEqual(costOverview(empty).notes, ['終わった AI の試行は、まだありません。']);
  const active = { started: 0, deadline: 1 };
  const started = { ...empty, task: { ...empty.task, active } };
  assert.match(costOverview(started).notes.join(''), /終わってから加わります/);
});

test('実行情報では、一部の試行だけが報告した見積額を総額に見せない', () => {
  const failed: AttemptRecord = { ...first, usage: { status: 'unreported' } };
  const reported: AttemptRecord = { ...second, usage: { ...second.usage, reported_usd: 0.04 } };
  const usage = { input_tokens: 1_200, output_tokens: 30, reported_usd: 0.04 };
  const view = recorded([failed, reported], { usd: 0.0408, unknown: 1, reported_usd: 0.04, reported: 1 });
  const mixed: Detail = { ...view, task: { ...view.task, usage } };
  const run = (shown: Detail) => render(EvidencePanel, shown).split('実行情報')[1];

  assert.match(run(mixed), /入出力トークン.*1,200 \/ 30/);
  assert.doesNotMatch(run(mixed), /見積額|\$/);
  // 履歴では、報告した件数と一緒に示す。
  assert.match(render(History, mixed), /CLI の見積額.*\$0\.0400（1 件が報告。上の額には足していません）/);

  // 試行ごとの費用を示さない以前の依頼とデモでは、合計を残す。
  for (const shown of [detail({ task: task({ usage }) }), { ...mixed, task: { ...mixed.task, demo: true } }])
    assert.match(run(shown), /CLI の見積額.*\$0\.0400/);
});

test('相談と準備の依頼でも、履歴の先頭に担当と費用を出し、長い明細は閉じておく', () => {
  const attempts = Array.from({ length: 60 }, (_, i) => ({ ...second, id: `attempt-${i}` }));
  const kinds: Partial<Task>[] = [{ stage: 'respond' }, { input: { ...task().input, mode: 'prepare' } }];
  for (const parts of kinds) {
    const view = recorded(attempts);
    const html = render(History, { ...view, task: { ...view.task, ...parts } });
    assert.ok(html.indexOf('担当と費用') < html.indexOf('主な出来事'));
    const [shown, folded] = html.split('<details');
    assert.match(shown, /標準 API 相当額.*請求額ではありません/);
    assert.doesNotMatch(shown, /使われたモデル/);
    assert.match(folded, /試行ごとの明細 · 60 件/);
    assert.doesNotMatch(html, /<details[^>]* open/);
    assert.doesNotMatch(html, /attempt-/);
  }
});

test('単価の出典と確認日を示し、読み取れない版と、開けない URL を区別する', () => {
  const html = render(History, recorded([first, second]));
  assert.match(html, /単価の出典 · 料金版 e1/);
  assert.match(html, /2026-01-02 に確認.*href="https:\/\/example\.com\/pricing".*地域料金を含まない/);
  assert.match(render(History, recorded([second], { editions: [{ name: 'e0' }] })), /出典を読み取れません/);
  for (const url of ['javascript:alert(1)', 'http://example.com', 'https://a b'])
    assert.equal(sourceLink(url), null);
});

const expired: AttemptRecord = { ...first, code: 'provider_auth', usage: { status: 'unstarted', usd: 0 } };
const handover = {
  revision: 3,
  at: 0,
  kind: 'handover',
  detail: 'Codex は認証を使えません。同じ工程を Claude Code で続けます。運用者が更新してください。',
};

test('引き継いだ後も、認証の直しは同じ提供元の次の試行まで概要と履歴に残す', () => {
  const view = { ...recorded([expired, second]), history: [handover] };
  assert.equal(authNotice(view)?.title, 'Codex の認証を使えませんでした');
  for (const component of [Overview, History]) {
    assert.match(render(component, view), /Codex の認証を使えませんでした.*運用者が更新してください/);
  }
  const repaired = { ...first, id: 'c', code: undefined };
  assert.equal(authNotice({ ...recorded([expired, second, repaired]), history: [handover] }), null);

  // 人の対応が要らない切替と、結果を受け取れなかった試行では出さない。
  assert.equal(authNotice({ ...recorded([first, second]), history: [handover] }), null);
  const lost: AttemptRecord = { ...expired, usage: { status: 'unobserved' } };
  assert.equal(authNotice({ ...recorded([lost, second]), history: [handover] }), null);
});

test('両方の AI を使えない保留は、理由と再開の操作を 1 度だけ示す', () => {
  const message = 'この工程を続けられる AI がありません。Codex は認証を使えません。';
  const problem = { code: 'providers_unavailable', message };
  const attempts = [expired, { ...second, code: 'provider_quota' }];
  const stopped = task({ state: 'blocked', stage: 'implement', attempts, problem });
  const view = detail({ task: stopped, actions: ['retry'], history: [handover], cost: summary() });
  assert.equal(authNotice(view), null);
  assert.deepEqual(agentNotice(view), attention(view));
  assert.match(agentNotice(view)?.body ?? '', /使えません。再開するには「この工程を再試行」を選びます。$/);
  // 再開した後は、止まっているように見せず、まだ確かめられていない認証の直しだけを残す。
  const resumed: Detail = { ...view, task: { ...stopped, state: 'running' } };
  assert.equal(attention(resumed), null);
  assert.equal(agentNotice(resumed)?.title, 'Codex の認証を使えませんでした');

  const codes = ['auth', 'limit', 'provider_auth', 'provider_model', 'provider_missing', 'unexpected_model'];
  for (const code of codes) {
    const notice = attention(detail({ task: { ...stopped, problem: { code, message } } }));
    assert.match(notice?.title ?? '', /AI|モデル/, code);
  }
});

test('知らない提供元、工程、符号は、知っている値に見せず元の名前で示す', () => {
  const record = {
    ...second,
    stage: 'audit',
    code: 'constructor',
    agent: { provider: 'other', auth: 'token' },
    usage: { status: 'waiting' },
  } as unknown as AttemptRecord;
  const [row] = attemptRows([record]);
  assert.deepEqual(
    [row.work, row.agent, row.outcome.label],
    ['audit', 'other · モデル不明', '不採用 · constructor'],
  );
  assert.equal(value(row.facts, '担当'), 'other（token）');
  assert.equal(value(row.facts, '内訳がない理由'), 'waiting');
});
