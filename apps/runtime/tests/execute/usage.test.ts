import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { Request, Result } from '@sacty/contracts/job';
import type { UsageDetails } from '@sacty/contracts/usage';
import { validateResult } from '@sacty/domain/job';

import { execute } from '../../src/execute.js';
import { file, sample, secret } from '../prompt/requests.js';

const model = 'claude-opus-5-6';
const totals = { input_tokens: 2, output_tokens: 3 };
const counts = { inputTokens: 2, outputTokens: 3, cacheReadInputTokens: 40, cacheCreationInputTokens: 0 };
const envelope = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  structured_output: { summary: '登録の順序を直した', dependency: '', question: '' },
  usage: totals,
  total_cost_usd: 0.25,
  modelUsage: { [model]: counts },
};
const details: UsageDetails = {
  status: 'reported',
  models: [{ model, tokens: { input: 2, cache_read: 40, output: 3 }, cache_write: 0 }],
  reported_usd: 0.25,
};

const plain = sample('implement');
const asking: Request = { ...plain, usage_details: true };

/** Runs the script in place of the CLI. In it, `reply` prints the envelope. */
async function run(
  script: string | undefined,
  request: Request = asking,
  reply: object = envelope,
  signal?: AbortSignal,
): Promise<Result> {
  const bin = await mkdtemp(join(tmpdir(), 'sacty-usage-'));
  const { PATH = '' } = process.env;
  try {
    await writeFile(join(bin, 'reply'), JSON.stringify(reply));
    if (script !== undefined) {
      const lines = ['#!/bin/sh', `reply() { cat '${join(bin, 'reply')}'; }`, script, ''];
      await writeFile(join(bin, 'claude'), lines.join('\n'), { mode: 0o700 });
    }
    // Without a script, no CLI can be found at all.
    process.env.PATH = script === undefined ? bin : `${bin}:${PATH}`;
    const result = await execute(request, signal);
    validateResult(result, request.stage, { holdsUnmet: true });
    return result;
  } finally {
    process.env.PATH = PATH;
    await rm(bin, { recursive: true, force: true });
  }
}

test('an outcome that is not accepted still explains what it has used', async () => {
  const cases: [string, string | undefined][] = [
    ['reply', undefined],
    ['reply; exit 3', 'cli'],
    ['ln -s /etc/hosts link; reply', 'workspace'],
    ['printf %s "$ANTHROPIC_API_KEY" > new.txt; reply', 'credential_output'],
  ];
  for (const [script, code] of cases) {
    const { problem, usage } = await run(script);
    assert.equal(problem?.code, code, script);
    assert.deepEqual(usage, { ...totals, reported_usd: 0.25, details }, script);
  }
});

test('without the wish, the answer has the same fields as before', async () => {
  for (const script of ['reply', 'reply; exit 3']) {
    assert.deepEqual((await run(script, plain)).usage, { ...totals, reported_usd: 0.25 }, script);
  }
  assert.deepEqual((await run(undefined, plain)).usage, { input_tokens: 0, output_tokens: 0 });
});

test('a CLI that is stopped before its report is not free', async () => {
  const late = await run('sleep 30; reply', { ...asking, timeout_seconds: 2 });
  assert.equal(late.problem?.code, 'timeout');
  assert.deepEqual(late.usage, { input_tokens: 0, output_tokens: 0, details: { status: 'unreported' } });

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 1000);
  const cancelled = await run('sleep 30; reply', asking, envelope, stop.signal);
  clearTimeout(timer);
  assert.notEqual(cancelled.problem, undefined);
  assert.deepEqual(cancelled.usage.details, { status: 'unreported' });
});

test('an attempt that never starts its CLI says so', async () => {
  const unstarted = { input_tokens: 0, output_tokens: 0, details: { status: 'unstarted' } };
  assert.deepEqual((await run(undefined)).usage, unstarted);
  assert.deepEqual((await run('reply', asking, envelope, AbortSignal.abort())).usage, unstarted);
  // Skills that nobody has asked for stop the work before anything else.
  const unexpected = await execute(asking, undefined, undefined, { 'skills/audit/SKILL.md': file('手順') });
  assert.equal(unexpected.problem?.code, 'context');
  assert.deepEqual(unexpected.usage, unstarted);
  assert.equal(unexpected.service_calls, undefined);
  const services = [{ name: 'wiki', project: 'stock', url: 'https://sample.invalid/wiki', write: true }];
  const consultation = sample('respond', { mode: 'ask', services }, 'codex');
  const blocked = await execute(consultation, undefined, undefined, { 'skills/audit/SKILL.md': file('手順') });
  validateResult(blocked, 'respond');
  assert.equal(blocked.problem?.code, 'context');
  assert.deepEqual(blocked.service_calls, []);
});

test('a credential in the name of a model does not leave the environment', async () => {
  const result = await run('reply', asking, { ...envelope, modelUsage: { [secret]: counts } });
  assert.ok(!JSON.stringify(result).includes(secret));
  // The work itself is not affected.
  assert.equal(result.problem, undefined);
  assert.deepEqual(result.usage, {
    ...totals,
    reported_usd: 0.25,
    details: { status: 'unreported', reported_usd: 0.25 },
  });
});
