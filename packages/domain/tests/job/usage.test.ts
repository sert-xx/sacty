import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Request, Usage } from '@sacty/contracts/job';
import { Stage } from '@sacty/contracts/policy';
import type { ModelUsage, UsageDetails } from '@sacty/contracts/usage';
import { maxReportedModels } from '@sacty/contracts/usage';

import { addUsage, fail, validateRequest, validateResult, validateStatus } from '../../src/job.js';

const nothing: Usage = { input_tokens: 0, output_tokens: 0 };
const totals: Usage = { input_tokens: 10, output_tokens: 4 };
const opus: ModelUsage = {
  model: 'claude-opus-5-6',
  tokens: { input: 2, cache_read: 0, cache_write_short: 0, cache_write_long: 5, output: 3 },
  reasoning: 1,
};
const helper: ModelUsage = { model: 'vendor/helper:1@v2[1m]', tokens: { output: 1 }, cache_write: 0 };
const details: UsageDetails = { status: 'reported', models: [opus, helper], reported_usd: 0 };

/** The usage is returned even if the outcome is not accepted. */
const failed = (usage: unknown): unknown => ({ ...fail('invalid_output', '読めません'), usage });

function refuses(usage: unknown, stage: Stage = 'plan'): void {
  assert.throws(() => validateResult(failed(usage), stage), Error, `${stage} ${JSON.stringify(usage)}`);
}

test('every stage with an agent can return the details, a verification cannot', () => {
  for (const stage of Object.values(Stage)) {
    if (stage === 'verify') continue;
    for (const usage of [totals, { ...totals, details }, { ...nothing, details: { status: 'unreported' } }]) {
      assert.doesNotThrow(() => validateResult(failed(usage), stage), stage);
    }
  }
  assert.doesNotThrow(() => validateResult(failed(nothing), 'verify'));
  for (const status of ['unreported', 'unstarted']) refuses({ ...nothing, details: { status } }, 'verify');
});

test('details that cannot be right are refused', () => {
  const many = Array.from({ length: maxReportedModels + 1 }, (_, index) => ({ ...helper, model: `m${index}` }));
  assert.doesNotThrow(() =>
    validateResult(failed({ ...totals, details: { ...details, models: many.slice(1) } }), 'plan'),
  );
  const wrong: unknown[] = [
    null,
    { ...details, status: 'free' },
    { ...details, status: 'unreported' },
    { ...details, status: undefined },
    { ...details, note: 'x' },
    { ...details, models: undefined },
    { ...details, models: [] },
    { ...details, models: many },
    // Either pair could be counted twice.
    { ...details, models: [opus, opus] },
    { ...details, models: [{ tokens: { output: 1 } }, { tokens: { output: 2 } }] },
  ];
  for (const cost of [-1, NaN, Infinity, '1', null]) wrong.push({ ...details, reported_usd: cost });
  for (const model of ['', '_a', '../a', 'a b', 'a\nb', 'モデル', 'a'.repeat(129), null]) {
    wrong.push({ ...details, models: [{ ...opus, model }] });
  }
  for (const count of [-1, 0.5, 2 ** 53, '2', null]) {
    wrong.push(
      { ...details, models: [{ ...opus, tokens: { ...opus.tokens, input: count } }] },
      { ...details, models: [{ ...opus, cache_write: count }] },
      { ...details, models: [{ ...opus, reasoning: count }] },
    );
  }
  const changes = [{ tokens: undefined }, { tokens: { cached: 1 } }, { single_request: false }, { usd: 1 }];
  for (const change of changes) wrong.push({ ...details, models: [{ ...opus, ...change }] });
  for (const value of wrong) refuses({ ...totals, details: value });
});

test('an agent that was never started has neither used nor achieved anything', () => {
  const unstarted = { status: 'unstarted' };
  assert.doesNotThrow(() => validateResult(failed({ ...nothing, details: unstarted }), 'plan'));
  refuses({ ...totals, details: unstarted });
  refuses({ ...nothing, reported_usd: 0.1, details: unstarted });
  refuses({ ...nothing, details: { ...unstarted, reported_usd: 0 } });

  const done = (status: string) => ({ summary: '一行変更', usage: { ...nothing, details: { status } } });
  assert.doesNotThrow(() => validateResult(done('unreported'), 'implement'));
  assert.throws(() => validateResult(done('unstarted'), 'implement'));
});

test('the details never become part of a sum', () => {
  assert.deepEqual(addUsage(totals, { ...totals, details }), { input_tokens: 20, output_tokens: 8 });
});

test('a relay passes the details on', () => {
  const id = 'a'.repeat(32);
  const finished = (usage: unknown) => ({ id, phase: 'finished', result: failed(usage) });
  assert.doesNotThrow(() => validateStatus(finished({ ...totals, details }), id));
  const unknown = { ...details, extra: true };
  assert.throws(() => validateStatus(finished({ ...totals, details: unknown }), id));
});

test('only a stage with an agent can ask, and in a single way', () => {
  const plan: Request = {
    version: 1,
    id: 'a'.repeat(32),
    stage: 'plan',
    timeout_seconds: 60,
    files: {},
    context: { rules: [], skills: {} },
    agent: { provider: 'codex' },
    credential: { mode: 'api-key', value: 'synthetic' },
    input: { title: '件数', request: '', criteria: ['負数を表示しない'] },
  };
  assert.doesNotThrow(() => validateRequest(plan));
  assert.doesNotThrow(() => validateRequest({ ...plan, usage_details: true }));
  for (const value of [false, null, 1, 'true']) {
    assert.throws(() => validateRequest({ ...plan, usage_details: value }), Error, String(value));
  }

  const verify: Request = {
    ...plan,
    credential: undefined,
    stage: 'verify',
    agent: { provider: '' },
    checks: [['npm', 'test']],
  };
  assert.doesNotThrow(() => validateRequest(verify));
  assert.throws(() => validateRequest({ ...verify, usage_details: true }));
});
