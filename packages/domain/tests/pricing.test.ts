import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Usage } from '@sacty/contracts/job';
import type { ModelPrice, PriceList, Pricing, Rates } from '@sacty/contracts/pricing';
import type { AttemptRecord, UsageRecord, UsedAgent } from '@sacty/contracts/task';
import type { ModelUsage, TokenCounts, UsageDetails } from '@sacty/contracts/usage';

import { costSummary, fixPrices, priceUsage } from '../src/pricing.js';

/** In the order input, cache read, short cache write, long cache write, output. */
type Five = [number, number, number, number, number];

const five = ([input, read, short, long, output]: Five): Required<Rates & TokenCounts> => ({
  input,
  cache_read: read,
  cache_write_short: short,
  cache_write_long: long,
  output,
});

const long_context = { above: 272_000, input_factor: 2, output_factor: 1.5 };
const common: PriceList = {
  codex: {
    'gpt-6.1-sol': { rates: five([2, 0.1, 2.5, 5, 10]), long_context },
    'gpt-6.1-terra': { rates: five([1, 0.05, 1.25, 2.5, 5]), long_context },
    'gpt-6-luna': { rates: five([0.1, 0.01, 0.125, 0.25, 0.5]), long_context },
  },
  claude: {
    'claude-opus-5-6': { rates: five([4, 0.2, 5, 8, 20]) },
    'claude-sonnet-5-6': { rates: five([2, 0.1, 2.5, 4, 10]) },
  },
};
const contract: PriceList = {
  codex: { 'gpt-6.1-terra': { rates: five([0.8, 0.05, 1.25, 2.5, 4]), long_context, overridden: true } },
  claude: { 'claude-opus-5-6': { rates: five([3.2, 0.2, 5, 8, 16]), overridden: true } },
};
const pricing: Pricing = {
  edition: 'e1',
  sources: { e1: [{ provider: 'codex', url: 'https://example.com', confirmed: '2026-01-01', terms: 'text' }] },
  common,
  backends: { private: contract },
};

const terra: UsedAgent = { provider: 'codex', model: 'gpt-6.1-terra', auth: 'api-key' };
const opus: UsedAgent = { provider: 'claude', model: 'claude-opus-5-6', auth: 'subscription' };
const none: Usage = { input_tokens: 0, output_tokens: 0 };

function price(agent: UsedAgent, models: ModelUsage[], backend = 'local'): UsageRecord {
  const details: UsageDetails = { status: 'reported', models };
  return priceUsage({ ...none, details }, agent, fixPrices(pricing, backend, agent.provider));
}

/** One model with a price of its own. */
function priceAt(modelPrice: ModelPrice, usage: ModelUsage): UsageRecord {
  const basis = { edition: 'e1', backend: 'local', provider: terra.provider, models: { special: modelPrice } };
  const details: UsageDetails = { status: 'reported', models: [usage] };
  return priceUsage({ ...none, details }, { ...terra, model: 'special' }, basis);
}

function near(actual: number | undefined, expected: number, label = ''): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-12, `${label} ${actual} != ${expected}`);
}

test('an attempt costs the sum of its counts at the public or at the replaced rates', () => {
  const cases: [UsedAgent, ModelUsage, number, number?][] = [
    [terra, { tokens: five([6_000, 3_000, 1_000, 0, 1_000]) }, 0.0124, 0.0102],
    [opus, { tokens: five([6_000, 3_000, 1_000, 0, 1_000]) }, 0.0496, 0.0408],
    [opus, { tokens: five([2, 2_806, 0, 605, 3]) }, 0.0054692, 0.0054556],
    [terra, { tokens: { input: 16_170, cache_read: 0, output: 5 }, cache_write: 0 }, 0.016195, 0.012956],
    [terra, { tokens: { input: 11_550, cache_read: 0, output: 5 }, cache_write: 0 }, 0.011575],
    [{ ...terra, model: 'gpt-6.1-sol' }, { tokens: five([11_616, 0, 0, 0, 5]) }, 0.023282],
    [{ ...terra, model: 'gpt-6-luna' }, { tokens: five([10_925, 0, 0, 0, 5]) }, 0.001095],
    [opus, { model: 'claude-opus-5-6', tokens: five([2, 649, 0, 1_669, 3]) }, 0.0135498],
    [opus, { model: 'claude-sonnet-5-6', tokens: five([2, 649, 0, 2_015, 3]) }, 0.0081589],
  ];
  for (const [agent, usage, standard, replaced] of cases) {
    const record = price(agent, [usage]);
    near(record.usd, standard, agent.model);
    assert.equal(record.partial, undefined);
    assert.equal(record.edition, 'e1');
    assert.equal(record.models?.[0].priced_as, usage.model ?? agent.model);
    assert.equal(record.models?.[0].overridden, undefined);
    if (replaced === undefined) continue;
    const own = price(agent, [usage], 'private');
    near(own.usd, replaced, agent.model);
    assert.equal(own.models?.[0].overridden, true);
  }
});

test('the prices of a backend are selected by its own name only', () => {
  assert.equal(fixPrices(pricing, 'private', 'codex').models, contract.codex);
  for (const backend of ['local', 'constructor']) {
    assert.deepEqual(fixPrices(pricing, backend, 'claude'), {
      edition: 'e1',
      backend,
      provider: 'claude',
      models: common.claude,
    });
  }
});

test('a long request is one whose whole input exceeds the limit', () => {
  const cases: [ModelUsage, number][] = [
    [{ tokens: five([272_000, 0, 0, 0, 1_000]), single_request: true }, 0.277],
    [{ tokens: five([272_001, 0, 0, 0, 1_000]), single_request: true }, 0.551502],
    [{ tokens: five([1, 272_000, 0, 0, 0]), single_request: true }, 0.027202],
    // Several requests that stay below the limit together are all short.
    [{ tokens: five([272_000, 0, 0, 0, 1_000]) }, 0.277],
  ];
  for (const [usage, expected] of cases) {
    const record = price(terra, [usage]);
    near(record.usd, expected);
    assert.equal(record.models?.[0].gaps, undefined);
  }
  const unclear = price(terra, [{ tokens: five([272_001, 0, 0, 0, 1_000]) }]);
  near(unclear.usd, 0.277001);
  assert.equal(unclear.partial, true);
  assert.deepEqual(unclear.models?.[0].gaps, ['long_context']);
});

test('a stated rate for long requests is final, and a cheaper one lowers the limit of an unclear sum', () => {
  const rates = five([0.8, 0.05, 1.25, 2.5, 4]);
  const usage: ModelUsage = { tokens: five([272_001, 0, 0, 0, 1_000]) };
  const single: ModelUsage = { ...usage, single_request: true };
  const cheaper: ModelPrice = { rates, long_context: { ...long_context, rates: { input: 0.5 } } };
  near(priceAt(cheaper, single).usd, 0.1420005);
  const unclear = priceAt(cheaper, usage);
  near(unclear.usd, 0.1400005);
  assert.deepEqual(unclear.models?.[0].gaps, ['long_context']);

  const free: ModelPrice = { rates, long_context: { ...long_context, rates: { input: 0 } } };
  near(priceAt(free, single).usd, 0.006);

  // Without a difference in the rates, the number of requests does not matter.
  const same = priceAt({ rates, long_context: { ...long_context, rates } }, usage);
  near(same.usd, 0.2216008);
  assert.equal(same.partial, undefined);

  // A count that is missing could have made the request long.
  const incomplete = priceAt(cheaper, { tokens: { input: 1_000, output: 0 }, cache_write: 0 });
  near(incomplete.usd, 0.0005);
  assert.deepEqual(incomplete.models?.[0].gaps, ['count', 'long_context']);
});

test('what is missing makes an amount partial or unknown, but never zero', () => {
  const cases: [ModelPrice, ModelUsage, number | undefined, string[]][] = [
    [common.claude['claude-opus-5-6'], { tokens: { input: 1_000, output: 1_000 } }, 0.024, ['count']],
    [
      common.codex['gpt-6.1-terra'],
      { tokens: { input: 1_000, cache_read: 0, output: 0 }, cache_write: 8 },
      0.00101,
      ['cache_lifetime'],
    ],
    [{ rates: { input: 1 } }, { tokens: five([1_000, 0, 0, 0, 5]) }, 0.001, ['rate']],
    [{ rates: { input: 1 } }, { tokens: five([0, 0, 0, 0, 5]) }, undefined, ['rate']],
    [
      common.claude['claude-opus-5-6'],
      { tokens: { output: 0 }, cache_write: 8 },
      0.00004,
      ['count', 'cache_lifetime'],
    ],
    // The cheaper lifetime is free, and an amount of zero would look exact.
    [
      { rates: five([1, 1, 0, 2, 1]) },
      { tokens: { input: 0, cache_read: 0, output: 0 }, cache_write: 8 },
      undefined,
      ['cache_lifetime'],
    ],
  ];
  for (const [modelPrice, usage, expected, gaps] of cases) {
    const record = priceAt(modelPrice, usage);
    assert.deepEqual(record.models?.[0].gaps, gaps);
    if (expected !== undefined) near(record.usd, expected);
    else assert.equal(record.usd, undefined);
    assert.equal(record.partial, expected === undefined ? undefined : true);
  }
});

test('a cache write without its lifetime counts at the cheapest rate that can apply', () => {
  // The same counts cost exactly 0.0124 if the cache was kept for the short time.
  const usage: ModelUsage = { tokens: { input: 6_000, cache_read: 3_000, output: 1_000 }, cache_write: 1_000 };
  for (const [backend, expected] of [
    ['local', 0.0124],
    ['private', 0.0102],
  ] as const) {
    const record = price(terra, [usage], backend);
    near(record.usd, expected, backend);
    assert.equal(record.partial, true);
    assert.deepEqual(record.models?.[0].gaps, ['cache_lifetime']);
  }

  // A contract can also make the longer lifetime the cheaper one.
  const written: ModelUsage = { tokens: { input: 0, cache_read: 0, output: 0 }, cache_write: 1_000 };
  near(priceAt({ rates: five([1, 1, 3, 2, 1]) }, written).usd, 0.002);

  // Neither the lifetime nor the length of the requests is known.
  const many: ModelUsage = { ...written, cache_write: 300_000 };
  const unclear = price(terra, [many]);
  near(unclear.usd, 0.375);
  assert.deepEqual(unclear.models?.[0].gaps, ['cache_lifetime', 'long_context']);
  const single = price(terra, [{ ...many, single_request: true }]);
  near(single.usd, 0.75);
  assert.deepEqual(single.models?.[0].gaps, ['cache_lifetime']);
});

test('a lifetime without a rate leaves no lower limit for the cache writes', () => {
  const usage: ModelUsage = { tokens: { input: 1_000, cache_read: 0, output: 0 }, cache_write: 1_000 };
  const known = { input: 1, cache_read: 1, output: 1 };
  for (const rates of [known, { ...known, cache_write_short: 1 }, { ...known, cache_write_long: 2 }]) {
    const record = priceAt({ rates }, usage);
    near(record.usd, 0.001);
    assert.equal(record.partial, true);
    assert.deepEqual(record.models?.[0].gaps, ['rate', 'cache_lifetime']);
  }
});

test('counts of another model never get the price of the configured one', () => {
  const tokens = five([10_000, 0, 0, 0, 1_000]);
  const replaced = price(terra, [{ model: 'gpt-6-luna', tokens }]);
  near(replaced.usd, 0.0015);
  assert.equal(replaced.partial, undefined);
  assert.equal(replaced.models?.[0].priced_as, 'gpt-6-luna');

  // A runtime names both if nobody knows which one has used how much.
  for (const model of ['mixed:gpt-6.1-terra/gpt-6-luna', 'private-model']) {
    const unclear = price(terra, [{ model, tokens }]);
    assert.deepEqual(unclear, { status: 'reported', models: [{ model, tokens, gaps: ['model'] }] });
    assert.equal(costSummary([attempt('a', unclear)]).unknown, 1);
  }
});

test('a rate of zero is a price, whatever else is unclear about the usage', () => {
  const free: ModelPrice = { rates: five([0, 0, 0, 0, 0]), long_context, overridden: true };
  const record = priceAt(free, { tokens: { input: 300_000, cache_read: 0, output: 5 }, cache_write: 500 });
  assert.equal(record.usd, 0);
  assert.equal(record.partial, undefined);
  assert.equal(record.models?.[0].gaps, undefined);
});

test('every model has its own price, and an unknown one is not guessed', () => {
  const main: ModelUsage = { model: 'claude-opus-5-6', tokens: five([6_000, 3_000, 1_000, 0, 1_000]) };
  const helper: ModelUsage = { model: 'claude-sonnet-5-6', tokens: five([1_000, 0, 0, 0, 100]) };
  const both = price(opus, [main, helper]);
  near(both.usd, 0.0526);
  assert.equal(both.partial, undefined);

  for (const model of ['claude-opus-5-6-other', 'constructor', '']) {
    const mixed = price(opus, [main, { ...helper, model }]);
    near(mixed.usd, 0.0496, model);
    assert.equal(mixed.partial, true);
    assert.deepEqual(mixed.models?.[1], { ...helper, model, gaps: ['model'] });
  }
  const unnamed = price({ provider: 'codex', auth: 'api-key' }, [{ tokens: five([1, 0, 0, 0, 1]) }]);
  assert.deepEqual(unnamed.models?.[0].gaps, ['model']);

  const aliased = priceAt({ rates: five([1, 1, 1, 1, 1]), aliases: ['other'] }, { ...helper, model: 'other' });
  near(aliased.usd, 0.0011);
  assert.equal(aliased.models?.[0].priced_as, 'special');
});

test('an attempt without prices keeps its counts and the estimate of the CLI', () => {
  const models: ModelUsage[] = [{ tokens: five([1, 0, 0, 0, 1]) }];
  const details: UsageDetails = { status: 'reported', models, reported_usd: 0 };
  assert.deepEqual(priceUsage({ ...none, details }, terra, undefined), {
    status: 'reported',
    models: [{ ...models[0], gaps: ['basis'] }],
    reported_usd: 0,
  });
});

test('only a CLI that was never started has used nothing', () => {
  const basis = fixPrices(pricing, 'local', 'codex');
  const zero: ModelUsage = { tokens: five([0, 0, 0, 0, 0]) };
  const cases: [UsageDetails, UsageRecord][] = [
    [{ status: 'unstarted' }, { status: 'unstarted', usd: 0 }],
    [{ status: 'unreported' }, { status: 'unreported' }],
    [
      { status: 'unreported', reported_usd: 0 },
      { status: 'unreported', reported_usd: 0 },
    ],
    [{ status: 'reported', models: [zero] }, { status: 'unreported' }],
  ];
  for (const [details, expected] of cases) {
    assert.deepEqual(priceUsage({ ...none, details }, terra, basis), expected);
  }
});

test('totals without details have no price, and their zero estimate says nothing', () => {
  const basis = fixPrices(pricing, 'local', 'codex');
  const totals: Usage = { input_tokens: 9, output_tokens: 9 };
  assert.deepEqual(priceUsage({ ...totals, reported_usd: 0 }, terra, basis), { status: 'undetailed' });
  assert.deepEqual(priceUsage({ ...totals, reported_usd: 0.5 }, terra, basis), {
    status: 'undetailed',
    reported_usd: 0.5,
  });
});

function attempt(id: string, usage: UsageRecord, agent = terra): AttemptRecord {
  return { id, revision: 1, stage: 'implement', digest: 'd1', agent, started: 0, usage };
}

test('a failed attempt counts, while a repeated notice does not', () => {
  const tokens = five([6_000, 3_000, 1_000, 0, 1_000]);
  const failed = { ...attempt('a', price(terra, [{ tokens }], 'private')), code: 'provider_quota' };
  const done = attempt('b', price(opus, [{ tokens }], 'private'), opus);
  const summary = costSummary([failed, done, done]);
  near(summary.usd, 0.051);
  assert.equal(summary.attempts, 2);
  assert.equal(summary.subscription, 1);
  assert.equal(summary.unknown + summary.partial, 0);
});

test('a summary counts what is unknown and never adds the estimates of the CLIs', () => {
  const records = [
    attempt('a', { status: 'reported', usd: 0.5, edition: 'e1', reported_usd: 0.25 }),
    attempt('b', { status: 'reported', usd: 0.25, partial: true, edition: 'e0' }),
    attempt('c', { status: 'unreported', reported_usd: 0 }),
    attempt('d', { status: 'unobserved' }, opus),
  ];
  assert.deepEqual(costSummary(records, pricing.sources), {
    attempts: 4,
    usd: 0.75,
    unknown: 2,
    partial: 1,
    subscription: 1,
    reported_usd: 0.25,
    reported: 2,
    editions: [{ name: 'e1', sources: pricing.sources['e1'] }, { name: 'e0' }],
  });
  assert.deepEqual(costSummary(records).editions, [{ name: 'e1' }, { name: 'e0' }]);
});

test('a summary shows zero only if nothing is unknown', () => {
  const unstarted = attempt('a', { status: 'unstarted', usd: 0 });
  assert.equal(costSummary([unstarted]).usd, 0);
  assert.equal(costSummary([unstarted, attempt('b', { status: 'unobserved' })]).usd, undefined);
  assert.equal(costSummary([]).usd, undefined);
});
