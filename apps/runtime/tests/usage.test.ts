import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Usage } from '@sacty/contracts/job';
import type { ModelUsage, UsageDetails } from '@sacty/contracts/usage';
import { maxReportedModels } from '@sacty/contracts/usage';
import { validDetails } from '@sacty/domain/job';

import { decodeAgent } from '../src/decode.js';
import { claudeDetails, codexDetails } from '../src/usage.js';
import { sample } from './prompt/requests.js';

const unreported: UsageDetails = { status: 'unreported' };
const reported = (...models: ModelUsage[]): UsageDetails => ({ status: 'reported', models });

/** Whatever a CLI prints, a receiver has to accept what is made of it. */
function sound(details: UsageDetails, label?: string): UsageDetails {
  assert.ok(validDetails(details), label ?? JSON.stringify(details));
  return details;
}

const codex = {
  input_tokens: 10_000,
  cached_input_tokens: 3000,
  cache_write_input_tokens: 1000,
  output_tokens: 1000,
  reasoning_output_tokens: 400,
};

test('Codex: what a cache has served is not counted as input again', () => {
  const tokens = { input: 6000, cache_read: 3000, output: 1000 };
  assert.deepEqual(sound(codexDetails(codex)), reported({ tokens, cache_write: 1000, reasoning: 400 }));

  const unused = { cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 };
  const uncached = { ...codex, ...unused };
  assert.deepEqual(
    sound(codexDetails(uncached)),
    reported({ tokens: { input: 10_000, cache_read: 0, output: 1000 }, cache_write: 0, reasoning: 0 }),
  );
});

test('Codex: a missing count stays missing and is not guessed from the others', () => {
  // The total then holds an unknown amount that has another price.
  assert.deepEqual(
    sound(codexDetails({ input_tokens: 12, output_tokens: 5 })),
    reported({ tokens: { output: 5 } }),
  );
  assert.deepEqual(
    sound(codexDetails({ input_tokens: 12, cached_input_tokens: 2, cache_write_input_tokens: null })),
    reported({ tokens: { cache_read: 2 } }),
  );
});

test('Codex: numbers that cannot be right are no report', () => {
  const zeros = Object.fromEntries(Object.keys(codex).map((name) => [name, 0]));
  const wrong: unknown[] = [undefined, null, [], 'usage', {}, zeros];
  for (const change of [
    { input_tokens: -1 },
    { input_tokens: 0.5 },
    { input_tokens: '10000' },
    { input_tokens: 2 ** 53 },
    { input_tokens: 3999 },
    { cached_input_tokens: -1 },
    { cached_input_tokens: 10_001 },
    { cache_write_input_tokens: 0.5 },
    { output_tokens: -1 },
    { output_tokens: {} },
  ]) {
    wrong.push({ ...codex, ...change });
  }
  wrong.push({ input_tokens: 1, cached_input_tokens: 2 });
  for (const usage of wrong) assert.deepEqual(codexDetails(usage), unreported, JSON.stringify(usage));

  // The reasoning is only shown, so a wrong one does not cost the rest.
  for (const reasoning of [-1, 0.5, '4', 1001, null]) {
    const details = sound(codexDetails({ ...codex, reasoning_output_tokens: reasoning }));
    const model = details.models?.[0];
    assert.ok(model);
    assert.equal(model.tokens.input, 6000);
    assert.equal(Object.hasOwn(model, 'reasoning'), false);
  }
});

/** The number is the one that the documentation of AWS uses for its examples. */
const profile = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/sample';

test('Codex: a sum of several models does not carry the name of one of them', () => {
  const named = (...models: string[]): string | undefined =>
    sound(codexDetails(codex, models)).models?.[0].model;
  assert.equal(named(), undefined);
  assert.equal(named('gpt-6-luna'), 'gpt-6-luna');
  assert.equal(named('gpt-6.1-terra', 'gpt-6-luna'), 'mixed:gpt-6.1-terra/gpt-6-luna');
  assert.equal(named('gpt-6.1-terra', profile), 'mixed:gpt-6.1-terra/private-model');
  // The counts must survive a name that no receiver accepts.
  assert.equal(named('gpt-6.1-terra', 'a'.repeat(128)), 'mixed');
  assert.equal(named('gpt-6.1-terra', '名前'), 'mixed');
});

const main = 'claude-opus-5-6';
const dated = 'claude-opus-5-6-20260901';
const other = 'claude-haiku-5-5';
const counts = {
  inputTokens: 2,
  outputTokens: 3,
  cacheReadInputTokens: 40,
  cacheCreationInputTokens: 30,
  thinkingTokens: 1,
};
const lifetimes = { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 };
const unassigned: ModelUsage = {
  model: main,
  tokens: { input: 2, cache_read: 40, output: 3 },
  cache_write: 30,
  reasoning: 1,
};
const assigned: ModelUsage = {
  model: main,
  tokens: { ...unassigned.tokens, cache_write_short: 10, cache_write_long: 20 },
  reasoning: 1,
};

function claude(modelUsage: unknown, cache_creation: unknown = lifetimes, extra: object = {}): UsageDetails {
  return sound(claudeDetails({ usage: { cache_creation }, modelUsage, ...extra }));
}

test('Claude Code: each model is reported under the name that the CLI gives', () => {
  assert.deepEqual(claude({ [main]: counts }), reported(assigned));
  const idle = { ...counts, cacheCreationInputTokens: 0, thinkingTokens: 0 };
  const helper = { ...unassigned, model: other, cache_write: 0, reasoning: 0 };
  assert.deepEqual(claude({ [other]: idle, [main]: counts }), reported(helper, assigned));
});

const official = (canonicalModel: string, provider = 'firstParty'): object => ({
  ...counts,
  canonicalModel,
  provider,
});

test('Claude Code: only the official name that the CLI states replaces another one', () => {
  assert.deepEqual(claude({ [dated]: official(main) }), reported(assigned));
  // Nothing is derived from the form of a name.
  assert.deepEqual(claude({ [dated]: counts }), reported({ ...assigned, model: dated }));
  const elsewhere = `vendor.${main}`;
  assert.deepEqual(
    claude({ [elsewhere]: official(main, 'bedrock') }),
    reported({ ...assigned, model: elsewhere }),
  );
});

test('Claude Code: two names of one model become a single entry', () => {
  const both = { [main]: counts, [dated]: official(main) };
  const sum = { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 40 };
  const tokens = { input: 4, cache_write_short: 20, cache_write_long: 40, output: 6 };
  const complete: ModelUsage = { model: main, tokens: { ...tokens, cache_read: 80 }, reasoning: 2 };
  assert.deepEqual(claude(both, sum), reported(complete));

  // A sum without one of its parts would look complete.
  const partly = { ...both, [dated]: { ...official(main), cacheReadInputTokens: undefined } };
  assert.deepEqual(claude(partly, sum), reported({ ...complete, tokens }));
});

test('Claude Code: the name of a model does not disclose an account', () => {
  for (const name of [profile, 'team/123456789012/model']) {
    const details = claude({ [name]: official(main, 'bedrock') });
    assert.deepEqual(details, reported({ ...assigned, model: 'private-model' }));
  }
});

test('Claude Code: the lifetimes of a cache are never divided between models', () => {
  const both = { [main]: counts, [other]: counts };
  const sum = { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 40 };
  assert.deepEqual(claude(both, sum), reported(unassigned, { ...unassigned, model: other }));

  // Nobody knows whether the second model has written a part.
  const silent = { inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 40, thinkingTokens: 1 };
  const partly: ModelUsage = { model: other, tokens: unassigned.tokens, reasoning: 1 };
  assert.deepEqual(claude({ [main]: counts, [other]: silent }), reported(unassigned, partly));

  for (const value of [null, {}, { ephemeral_1h_input_tokens: 30 }, sum]) {
    assert.deepEqual(claude({ [main]: counts }, value), reported(unassigned), JSON.stringify(value));
  }
});

test('Claude Code: without a list of models, the totals name none', () => {
  const usage = {
    input_tokens: 2,
    output_tokens: 3,
    cache_read_input_tokens: 40,
    cache_creation_input_tokens: 30,
    cache_creation: lifetimes,
    output_tokens_details: { thinking_tokens: 1 },
  };
  const unnamed: ModelUsage = { tokens: assigned.tokens, reasoning: 1 };
  for (const modelUsage of [undefined, null, {}]) {
    assert.deepEqual(sound(claudeDetails({ usage, modelUsage })), reported(unnamed));
  }
  assert.deepEqual(sound(claudeDetails({ usage: { output_tokens: 3 } })), reported({ tokens: { output: 3 } }));
});

test('Claude Code: the counts and the estimate do not depend on each other', () => {
  for (const cost of [0, 0.25]) {
    const estimate = { total_cost_usd: cost };
    assert.deepEqual(claude({ [main]: counts }, lifetimes, estimate), {
      ...reported(assigned),
      reported_usd: cost,
    });
    // The envelope of an early failure holds nothing but zeros.
    assert.deepEqual(claude({}, lifetimes, estimate), { ...unreported, reported_usd: cost });
    const negative = { [main]: { ...counts, inputTokens: -1 } };
    assert.deepEqual(claude(negative, lifetimes, estimate), { ...unreported, reported_usd: cost });
  }
  for (const cost of [-1, '1', null, Infinity]) {
    assert.deepEqual(claude({ [main]: counts }, lifetimes, { total_cost_usd: cost }), reported(assigned));
  }
});

test('Claude Code: an unusable name or an endless list is no report', () => {
  const many = Array.from({ length: maxReportedModels + 1 }, (_, index) => [`model-${index}`, counts]);
  for (const names of [
    { '': counts },
    { 'two words': counts },
    { ['a'.repeat(129)]: counts },
    { [main]: counts, '/tmp/file': counts },
    Object.fromEntries(many),
  ]) {
    // The totals must not stand in either, or they would be priced as another model.
    assert.deepEqual(claude(names, lifetimes, { usage: { input_tokens: 5 } }), unreported);
  }
});

test('nothing but counts, names of models and the estimate leaves the output', () => {
  const marker = 'synthetic-marker';
  const usage = { ...codex, note: marker, input_tokens_details: { marker } };
  assert.ok(!JSON.stringify(codexDetails(usage)).includes(marker));
  const envelope = {
    result: marker,
    session_id: marker,
    usage: { cache_creation: { ...lifetimes, marker }, service_tier: marker },
    modelUsage: { [main]: { ...counts, note: marker } },
  };
  assert.deepEqual(claudeDetails(envelope), reported(assigned));
});

/** Decodes the output without an answer, because the usage does not depend on one. */
async function usageOf(
  provider: ProviderName,
  events: unknown[],
  asking = true,
  code = 0,
  model?: string,
): Promise<Usage> {
  const stdout = Buffer.from(events.map((event) => JSON.stringify(event)).join('\n'));
  const agent = { provider, model };
  const request = {
    ...sample('implement', {}, provider),
    agent,
    ...(asking && { usage_details: true as const }),
  };
  const out = { stdout, stderr: Buffer.alloc(0), code };
  const result = await decodeAgent(request, out, join(tmpdir(), 'sacty-no-answer.json'));
  assert.notEqual(result.problem, undefined);
  return result.usage;
}

test('only a request that asks gets more than the totals', async () => {
  const completed = { type: 'turn.completed', usage: codex };
  const envelope = {
    type: 'result',
    subtype: 'error_max_turns',
    usage: { input_tokens: 2, output_tokens: 3 },
    modelUsage: { [main]: counts },
    total_cost_usd: 0,
  };
  const cases: [ProviderName, object, Usage][] = [
    ['codex', completed, { input_tokens: 10_000, output_tokens: 1000 }],
    ['claude', envelope, { input_tokens: 2, output_tokens: 3 }],
  ];
  for (const [provider, event, totals] of cases) {
    // A controller of an earlier version refuses any other field.
    assert.deepEqual(await usageOf(provider, [event], false), totals);
    assert.deepEqual(await usageOf(provider, [], false), { input_tokens: 0, output_tokens: 0 });
    const { details, ...rest } = await usageOf(provider, [event]);
    assert.deepEqual(rest, totals);
    assert.equal(details?.status, 'reported');
  }
});

test('Codex: the usage names the models behind it if one has replaced the configured one', async () => {
  const requested = 'gpt-6.1-terra';
  const message = `model rerouted: ${requested} -> gpt-6-luna (HighRiskCyberActivity)`;
  const notice = { type: 'item.completed', item: { type: 'error', message } };
  const command = { type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } };
  const completed = { type: 'turn.completed', usage: codex };
  const cases: [unknown[], string | undefined][] = [
    [[completed], undefined],
    [[notice, completed], 'gpt-6-luna'],
    [[command, notice, completed], `mixed:${requested}/gpt-6-luna`],
  ];
  for (const [events, model] of cases) {
    const { details } = await usageOf('codex', events, true, 0, requested);
    const used = details?.models?.[0];
    assert.ok(used);
    assert.deepEqual([used.model, used.tokens.input], [model, 6000]);
  }
});

test('a turn that fails or never ends keeps what was reported', async () => {
  const completed = { type: 'turn.completed', usage: codex };
  const later = { type: 'turn.completed', usage: { ...codex, input_tokens: 20_000 } };
  const input = async (events: unknown[], code = 0): Promise<number | undefined> =>
    (await usageOf('codex', events, true, code)).details?.models?.[0].tokens.input;
  assert.equal(await input([completed], 1), 6000);
  assert.equal(await input([{ type: 'turn.failed', usage: codex }], 1), 6000);
  // The second report includes the first one.
  assert.equal(await input([completed, later]), 16_000);
  // Without a report of its own, the failed turn has used an unknown amount more.
  const failed = { type: 'turn.failed', error: { message: 'stream disconnected' } };
  const totals = { input_tokens: 10_000, output_tokens: 1000 };
  assert.deepEqual(await usageOf('codex', [completed, failed], true, 1), { ...totals, details: unreported });

  for (const [provider, events] of [
    ['codex', []],
    ['codex', [{ type: 'turn.started' }]],
    ['codex', [{ type: 'turn.completed' }]],
    ['codex', [{ type: 'turn.failed', error: { message: 'stream disconnected' } }]],
    ['claude', []],
    ['claude', [{ type: 'assistant', usage: { input_tokens: 5 } }]],
    ['claude', [{ type: 'result', subtype: 'error_during_execution' }]],
  ] as [ProviderName, unknown[]][]) {
    const { details } = await usageOf(provider, events, true, 1);
    assert.deepEqual(details, unreported, `${provider} ${JSON.stringify(events)}`);
  }
});
