import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Service } from '@sacty/application/service';
import type { AttemptRecord, CostSummary, Detail, UsageRecord } from '@sacty/contracts/task';

import { row } from '../src/extra/output.js';
import { dollars } from '../src/show/costs.js';
import { detail, id, task } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

const tokens = {
  input: 6_000,
  cache_read: 3_000,
  cache_write_short: 1_000,
  cache_write_long: 0,
  output: 1_000,
};
const failed: AttemptRecord = {
  id: 'a',
  revision: 3,
  stage: 'implement',
  digest: 'd1',
  agent: { provider: 'codex', model: 'gpt-6.1-terra', auth: 'api-key' },
  started: 0,
  code: 'provider_quota',
  usage: {
    status: 'reported',
    models: [{ tokens, priced_as: 'gpt-6.1-terra', overridden: true, usd: 0.0102 }],
    usd: 0.0102,
    edition: 'e1',
  },
};
const done: AttemptRecord = {
  id: 'b',
  revision: 5,
  stage: 'implement',
  digest: 'd1',
  agent: { provider: 'claude', model: 'claude-opus-5-6', auth: 'subscription' },
  started: 0,
  usage: {
    status: 'reported',
    models: [{ model: 'claude-opus-5-6', tokens, priced_as: 'claude-opus-5-6', usd: 0.0408 }],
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
const cost: CostSummary = {
  attempts: 2,
  usd: 0.051,
  unknown: 0,
  partial: 0,
  subscription: 1,
  reported_usd: 0,
  reported: 1,
  editions: [{ name: 'e1', sources: [source] }],
};
const handedOver = detail({ task: task({ runs: 3, attempts: [failed, done] }), cost });

const methods = (shown: Detail): Partial<Service> => ({
  detail: async () => shown,
  current: () => Promise.reject(new Error('unavailable')),
});
const show = (shown: Detail, ...options: string[]): Promise<string> =>
  output(['show', id, ...options], methods(shown));

test('an amount above zero never looks like zero, and a lower limit is not rounded up', () => {
  const cases: [number, string, string][] = [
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
});

test('the overview only has the essentials and the way to the details', async () => {
  const text = await show(handedOver);
  includes(text, [
    row('標準 API 相当額', '$0.0510', '請求額ではありません'),
    row('担当', 'Codex 1 件、Claude Code 1 件'),
    row('CLI の見積額', '$0', '1 件が報告。上の額には足していません'),
    row('担当と費用の内訳', `show ${id} -costs`),
  ]);
  assert.doesNotMatch(text, /キャッシュの読み取り|example\.com/);
  const usage = { input_tokens: 10, output_tokens: 20, reported_usd: 0.04 };
  const summed = await show({ ...handedOver, task: { ...handedOver.task, usage } });
  assert.equal(summed.split('CLI の見積額').length, 2);

  // A consultation ends with its result, which is shown in another way.
  const content = { reason: '', answer: '足りています', evidence: [], assumptions: [], unknowns: [] };
  const artifact = { ref: `${id}@4`, base: 'b'.repeat(40), title: '在庫', request: '', content };
  includes(await show({ ...handedOver, artifact }), ['足りています', row('標準 API 相当額', '$0.0510')]);

  const unclear = await show({ ...handedOver, cost: { ...cost, unknown: 1, partial: 2 } });
  includes(unclear, [
    row('標準 API 相当額（分かっている分の小計）', '$0.0510 以上（不明 1 件、一部だけ 2 件）'),
  ]);
  const unknown = await show({ ...handedOver, cost: { ...cost, usd: undefined, unknown: 2 } });
  includes(unknown, ['不明（2 件のうち 2 件の金額が分かりません）']);
});

test('the details name the agent, the counts, the reasons and the sources of every attempt', async () => {
  const text = await show(handedOver, '-costs');
  includes(text, [
    '運用者が置き換えた分を含む',
    '定額契約の試行 1 件',
    row('1. 実装', '不採用（利用上限に到達）', '$0.0102'),
    row('   使われたモデル', 'CLI の報告なし。指定した gpt-6.1-terra で試算', '$0.0102（運用者の単価を含む）'),
    '書き込み（30 分） 1,000 / 書き込み（12 時間） 0 / 出力 1,000',
    row('   CLI の見積額', '報告なし'),
    row('2. 実装', '採用', '$0.0408'),
    row('   担当', 'Claude Code（定額契約）', '指定 claude-opus-5-6'),
    row('   使われたモデル', 'claude-opus-5-6', '$0.0408'),
    row('   CLI の見積額', '$0'),
    row('単価の出典', '料金版 e1'),
    row('  Codex', 'https://example.com/pricing', '2026-01-02 に確認'),
    '地域料金を含まない',
  ]);
  const { attempts } = handedOver.task;
  assert.deepEqual(JSON.parse(await output(['-json', 'show', id, '-costs'], methods(handedOver))), {
    cost,
    attempts,
  });
});

test('what is unknown, unexpected or never started is told apart', async () => {
  const one = (usage: UsageRecord, code?: string): Promise<string> =>
    show({ ...handedOver, task: task({ attempts: [{ ...done, code, usage }] }) }, '-costs');

  const unstarted = await one({ status: 'unstarted', usd: 0 }, 'provider_auth');
  includes(unstarted, [row('1. 実装', '不採用（認証を使えず）', '$0'), 'AI は起動していません']);
  const cases: [UsageRecord['status'], string][] = [
    ['unreported', 'CLI が使用量を報告しませんでした'],
    ['undetailed', '報告がないか、0 です'],
    ['unobserved', row('1. 実装', '結果を受け取れず', '金額不明')],
  ];
  for (const [status, expected] of cases) {
    includes(await one({ status }, 'provider_auth'), [expected, '金額不明']);
  }

  const mixed = await one({
    status: 'reported',
    usd: 0.001,
    partial: true,
    models: [
      { model: 'claude-sonnet-5-6', priced_as: 'claude-sonnet-5-6', tokens, usd: 0.001 },
      { model: 'other', tokens: { input: 1 }, cache_write: 9, gaps: ['model'] },
    ],
  });
  includes(mixed, [
    '$0.0010 以上',
    'claude-sonnet-5-6（指定した claude-opus-5-6 とは別の名前）',
    row('other（指定した claude-opus-5-6 とは別の名前）', '金額不明'),
    'キャッシュの読み取り 報告なし / 書き込み（保持時間は報告なし） 9',
    row('     金額の不足', 'このモデルの単価がありません'),
  ]);

  // Such writes are counted at the cheaper rate, so the text must not say that they are left out.
  const undated = await one({
    status: 'reported',
    usd: 0.001,
    partial: true,
    models: [
      {
        model: 'claude-opus-5-6',
        priced_as: 'claude-opus-5-6',
        tokens: { input: 1 },
        cache_write: 9,
        gaps: ['cache_lifetime'],
        usd: 0.001,
      },
    ],
  });
  includes(undated, [
    row('     金額の不足', 'キャッシュの保持時間が分からず、書き込みの額が実際より少ない可能性があります'),
  ]);
});

test('a failure of the CLI itself is told in words, not by its code', async () => {
  const cases: [code: string, reason: string][] = [
    ['cli', 'CLI が失敗'],
    ['process', 'CLI を実行できず'],
    ['output_limit', '出力の上限で停止'],
  ];
  for (const [code, reason] of cases) {
    const text = await show({ ...handedOver, task: task({ attempts: [{ ...failed, code }] }) }, '-costs');
    includes(text, [row('1. 実装', `不採用（${reason}）`, '$0.0102')]);
  }
});

/** The details of an attempt with a single model. Without `priced`, its amount is unknown. */
function used({ agent }: AttemptRecord, model: string | undefined, priced?: string): Promise<string> {
  const amount = priced === undefined ? { gaps: ['model' as const] } : { priced_as: priced, usd: 0.001 };
  const usage: UsageRecord = { status: 'reported', models: [{ model, tokens, ...amount }] };
  return show({ ...handedOver, task: task({ attempts: [{ ...done, agent, usage }] }) }, '-costs');
}

test('a mark of the runtime is explained and never passes for a name or for the configured model', async () => {
  const joint = '複数のモデルを使った可能性';
  const hidden = '名前を伏せたモデル';
  const reason = `${hidden}。元の名前はアカウントの情報を含む可能性があります`;
  const unassigned = 'どのモデルの分か分からないため、単価を選べません';
  const unlisted = 'このモデルの単価がありません';
  // The number is the one that the documentation of AWS uses for its examples.
  const profile = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/sample';
  const cases: [AttemptRecord, string | undefined, string, string][] = [
    [failed, undefined, 'CLI の報告なし', unassigned],
    [failed, 'mixed', joint, unassigned],
    [failed, 'mixed:gpt-6.1-terra/gpt-6-luna', `${joint}（gpt-6.1-terra、gpt-6-luna）`, unassigned],
    [failed, 'mixed:gpt-6.1-terra/private-model', `${joint}（gpt-6.1-terra、${hidden}）`, unassigned],
    // Nobody can tell which slash separates two names.
    [failed, 'mixed:gpt-6.1-terra/vendor/sample', `${joint}（gpt-6.1-terra/vendor/sample）`, unassigned],
    [failed, 'private-model', reason, unlisted],
    [done, 'private-model', reason, unlisted],
    // A runtime that does not hide such names.
    [done, profile, reason, unlisted],
    [done, 'team/123456789012/model', reason, unlisted],
  ];
  for (const [record, model, shown, gap] of cases) {
    const text = await used(record, model);
    includes(text, [row('   使われたモデル', shown, '金額不明'), row('     金額の不足', gap)]);
    assert.doesNotMatch(text, /mixed|private-model|arn:|123456789012|とは別の名前/);
  }
});

test('a name that the CLI has reported is shown as it is, even if it is spelled like a mark', async () => {
  const cases: [AttemptRecord, string, string?][] = [
    [done, 'mixed'],
    [done, 'mixed:a/b'],
    [failed, 'mixed-sample'],
    // A name with a price cannot be a mark.
    [failed, 'mixed:a/b', 'mixed:a/b'],
    [done, 'private-model', 'private-model'],
  ];
  for (const [record, model, priced] of cases) {
    const shown = `${model}（指定した ${record.agent.model} とは別の名前）`;
    const amount = priced === undefined ? '金額不明' : '$0.0010';
    includes(await used(record, model, priced), [row('   使われたモデル', shown, amount)]);
  }
});

test('an earlier task and a demo keep their totals, and nothing is guessed from them', async () => {
  const usage = { input_tokens: 10, output_tokens: 20, reported_usd: 0.00002 };
  const earlier = detail({ task: task({ state: 'ready', runs: 1, usage }) });
  const overview = await show(earlier);
  includes(overview, ['入力 10 / 出力 20 トークン　CLI の見積額 $0.000020']);
  assert.doesNotMatch(overview, /標準 API 相当額|-costs/);
  includes(await show(earlier, '-costs'), ['入力 10 / 出力 20 トークン', '試行ごとの記録がありません']);

  const demo = { ...handedOver, task: { ...handedOver.task, demo: true, usage } };
  assert.doesNotMatch(await show(demo), /標準 API 相当額/);
  const details = await show(demo, '-costs');
  assert.ok(details.includes('デモのため') && !details.includes('標準 API 相当額'));

  const none: CostSummary = { attempts: 0, unknown: 0, partial: 0, subscription: 0, reported: 0, editions: [] };
  const empty = await show(detail({ task: task({ attempts: [] }), cost: none }), '-costs');
  assert.ok(empty.includes('終わった AI の試行は、まだありません') && !empty.includes('不明'));
});

test('a login that needs a repair and a stop of both agents lead to the next step', async () => {
  const expired: AttemptRecord = { ...failed, code: 'provider_auth', usage: { status: 'unstarted', usd: 0 } };
  const event = { revision: 3, at: 0, kind: 'handover', detail: 'Codex の認証を直してください。' };
  const switched = { ...handedOver, history: [event], task: task({ attempts: [expired, done] }) };
  for (const options of [[], ['-costs']]) {
    includes(await show(switched, ...options), [row('認証の確認', event.detail)]);
  }
  const repaired = { ...failed, id: 'c', code: undefined };
  const later = { ...switched, task: task({ attempts: [expired, done, repaired] }) };
  assert.doesNotMatch(await show(later), /認証の確認/);

  const problem = { code: 'providers_unavailable', message: 'この工程を続けられる AI がありません。' };
  const attempts = [expired, { ...done, code: 'provider_quota' }];
  const stopped = { ...switched, task: task({ state: 'blocked', stage: 'implement', problem, attempts }) };
  for (const options of [[], ['-costs']]) {
    const text = await show({ ...stopped, actions: ['retry', 'cancel'] }, ...options);
    includes(text, [problem.message, row('再開', `retry ${id} -rev 5`)]);
    assert.doesNotMatch(text, /認証の確認/);
  }
  assert.doesNotMatch(await show({ ...stopped, actions: ['cleanup'] }), /再開/);
});

test('the details cannot be combined with the guidance', async () => {
  for (const other of [['-context'], ['-context', '-compare'], ['-compare']]) {
    await refused(start(['show', id, '-costs', ...other]).done, /show ID -costs/);
  }
});
