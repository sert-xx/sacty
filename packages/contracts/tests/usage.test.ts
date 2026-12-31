import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalJson, parseJson } from '../src/json.js';
import type { PriceFile } from '../src/pricing.js';
import {
  CostGap,
  RecordedStatus,
  type Attempt,
  type AttemptRecord,
  type CostSummary,
  type Detail,
  type PricedUsage,
  type Task,
  type UsageRecord,
  type UsedAgent,
} from '../src/task.js';
import { TokenKind, UsageStatus, type UsageDetails } from '../src/usage.js';

// Runtimes, stored records and price files use these values.
test('usage enumerations keep their wire values', () => {
  const cases: [Record<string, string>, string[]][] = [
    [TokenKind, ['input', 'cache_read', 'cache_write_short', 'cache_write_long', 'output']],
    [UsageStatus, ['reported', 'unreported', 'unstarted']],
    [RecordedStatus, ['reported', 'unreported', 'unstarted', 'undetailed', 'unobserved']],
    [CostGap, ['basis', 'model', 'count', 'rate', 'cache_lifetime', 'long_context']],
  ];
  for (const [values, expected] of cases) assert.deepEqual(Object.values(values), expected);
});

test('a reported zero is stored, while a missing count stays missing', () => {
  const details: UsageDetails = {
    status: 'reported',
    models: [{ tokens: { input: 0, output: 5 }, cache_write: 0 }],
    reported_usd: 0,
  };
  const record: AttemptRecord = {
    id: '0123456789abcdef0123456789abcdef',
    revision: 4,
    stage: 'implement',
    digest: 'd1',
    agent: { provider: 'claude', auth: 'api-key' },
    started: 1_700_000_000_000,
    usage: { status: 'reported', models: [{ tokens: { output: 3 }, gaps: ['count'] }], usd: 0.0054692 },
  };
  for (const value of [details, record]) assert.deepEqual(parseJson(canonicalJson(value)), value);
});

// The type check rejects these values if the format of the file changes.
test('a price file can state single rates, for every backend or for one', () => {
  const file: PriceFile = {
    version: 1,
    prices: { codex: { 'gpt-6.1-terra': { input: 0.8, output: 4 } } },
    backends: { private: { claude: { 'claude-opus-5-6': { input: 3.2, output: 16 } } } },
  };
  const least: PriceFile = { version: 1 };
  for (const value of [file, least]) assert.deepEqual(parseJson(canonicalJson(value)), value);
});

type Has<T, Name extends string> = Name extends keyof T ? true : false;

// The type check rejects this list if a client could receive a rate or a connection.
test('nothing that a client receives has a field for the prices or the connection', () => {
  const shown: [
    Has<Task, 'pricing'>,
    Has<Attempt, 'prices'>,
    Has<Detail, 'pricing'>,
    Has<AttemptRecord, 'prices'>,
    Has<UsageRecord, 'rates'>,
    Has<PricedUsage, 'rates'>,
    Has<CostSummary, 'rates'>,
    Has<UsedAgent, 'base_url'>,
    Has<UsedAgent, 'secret'>,
  ] = [false, false, false, false, false, false, false, false, false];
  assert.ok(shown.every((field) => !field));
});
