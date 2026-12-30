import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import type { Check, Result, Usage } from '@sacty/contracts/job';
import type { Deliverable, Judgment, Observation } from '@sacty/contracts/policy';
import { Stage } from '@sacty/contracts/policy';
import type { Delta } from '@sacty/contracts/worktree';

import {
  addUsage,
  completeSelection,
  fail,
  knownSelection,
  sampleKey,
  touchesBiomeConfig,
  validateResult,
  validCheck,
  validSample,
  validUsage,
} from '../../src/job.js';

const usage: Usage = { input_tokens: 0, output_tokens: 0 };
const result = (changes: Partial<Result>): Result => ({ usage, ...changes });
const file = (content: string) => ({ data: Buffer.from(content).toString('base64') });
const check: Check = { command: ['test'], exit: 0, output: '', truncated: false, duration_ms: 0 };
const response: Deliverable = { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] };
const observation: Observation = { summary: '確認済み', signals: [] };
const judgment: Judgment = { verdict: 'pass', action: '確認しました', responses: [] };

function rejects(value: unknown, stage: Stage, label?: string): void {
  assert.throws(() => validateResult(value, stage), Error, label ?? `${stage} ${JSON.stringify(value)}`);
}

test('a question comes before any change', () => {
  const ask = result({ summary: '未着手です', question: '対象を選んでください' });
  validateResult(ask, 'implement');
  validateResult({ ...ask, summary: '' }, 'implement');
  for (const bad of [
    { ...ask, summary: '  ' },
    { ...ask, summary: '', question: '' },
    { ...ask, changes: { a: null } },
    { ...ask, dependency: '共通の変更が必要' },
    { ...ask, question: '  ' },
    { ...ask, originals: { a: file('before') } },
  ]) {
    rejects(bad, 'implement');
  }
});

test('success, failure and the outcomes of other stages are never mixed', () => {
  const problem = { code: 'invalid_output', message: 'bad' };
  for (const mixed of [
    result({ observation, judgment }),
    result({ problem, judgment }),
    result({ observation, changes: { x: null } }),
    result({ judgment, checks: [check] }),
  ]) {
    for (const stage of Object.values(Stage)) rejects(mixed, stage);
  }
  validateResult(result({ checks: [check] }), 'verify');
  rejects(result({ checks: [check], problem }), 'verify');
  validateResult(result({ response }), 'respond');
  rejects(result({ response }), 'implement');
  rejects(result({ response }), 'plan');
  rejects(result({ response, changes: { a: null } }), 'respond');
  rejects(result({ response, problem }), 'respond');
  for (const stage of Object.values(Stage)) {
    validateResult(fail('timeout', '期限切れ'), stage);
    rejects(result({}), stage);
  }
  // Untyped callers can pass any name.
  rejects(result({}), 'other' as Stage);
});

test('the reason of a failure is one short line', () => {
  rejects(fail('', '期限切れ'), 'plan');
  rejects(fail('timeout', ''), 'plan');
  rejects(fail('timeout', 'a\nb'), 'plan');
  rejects(fail('timeout', 'a'.repeat(401)), 'plan');
});

test('unknown, missing and mistyped fields are rejected', () => {
  for (const bad of [
    { ...check, exit: undefined },
    { ...check, exit: null },
    { ...check, exit: false },
    { ...check, exit: '0' },
    { ...check, EXIT: 0 },
    { ...check, status: 'not-run' },
    null,
  ]) {
    rejects({ usage, checks: [bad] }, 'verify');
  }
  rejects({ checks: [check] }, 'verify');
  rejects({ usage, checks: [check], approved: true }, 'verify');
  rejects({ usage, checks: [check], problem: null }, 'verify');
  rejects({ usage, judgment: { ...judgment, verdict: 'approved' } }, 'decide');
  for (const content of [{}, { data: null }, { executable: true }, { data: '*' }, { data: '', mode: 511 }]) {
    rejects({ usage, summary: '一行変更', changes: { name: content } }, 'implement');
  }
  validateResult(result({ summary: '一行変更', changes: { name: { data: '' } } }), 'implement');
  rejects(result({ summary: '一行変更', changes: { '../name': file('x') } }), 'implement');
});

test('the formatter reports the exact changes that it left', () => {
  const changes: Delta = { a: file('formatted') };
  const formatting = { before: digest({ a: file('raw') }), after: digest(changes), count: 1 };
  validateResult(result({ summary: '整形', changes, formatting }), 'implement');
  for (const bad of [
    { ...formatting, after: formatting.before },
    { ...formatting, before: formatting.after },
    { ...formatting, before: 'unknown' },
    { ...formatting, count: 0 },
    { ...formatting, count: 2 },
  ]) {
    rejects(result({ summary: '整形', changes, formatting: bad }), 'implement');
  }
  assert.ok(touchesBiomeConfig({ 'web/biome.jsonc': null }));
  assert.ok(touchesBiomeConfig({ '.editorconfig': file('x') }));
  assert.equal(touchesBiomeConfig({ 'biome.json/readme.md': null }), false);
});

test('usage stays exact and is never lost to an overflow', () => {
  const max = Number.MAX_SAFE_INTEGER;
  for (const bad of [
    { ...usage, input_tokens: -1 },
    { ...usage, output_tokens: -1 },
    { ...usage, input_tokens: 0.5 },
    { ...usage, reported_usd: -1 },
    { ...usage, reported_usd: NaN },
    { ...usage, reported_usd: Infinity },
  ]) {
    assert.equal(validUsage(bad), false);
    assert.equal(addUsage(usage, bad), undefined);
    rejects({ ...fail('invalid_output', '読めません'), usage: bad }, 'review');
  }
  const next: Usage = { input_tokens: 1, output_tokens: 1, reported_usd: 1 };
  for (const full of [
    { ...usage, input_tokens: max },
    { ...usage, output_tokens: max },
    { ...usage, reported_usd: max },
  ]) {
    assert.equal(addUsage(full, next), undefined);
  }
  assert.deepEqual(addUsage(next, next), { input_tokens: 2, output_tokens: 2, reported_usd: 2 });
  assert.deepEqual(addUsage(usage, usage), usage);
  rejects(result({ checks: [check], usage: { ...usage, input_tokens: 1 } }), 'verify');
});

test('a sample is one canonical object of its own attempt', () => {
  const key = sampleKey('a'.repeat(32), ['/usr/bin/probe'], '{"n":1}');
  assert.notEqual(key, sampleKey('b'.repeat(32), ['/usr/bin/probe'], '{"n":1}'));
  assert.notEqual(key, sampleKey('a'.repeat(32), ['/usr/bin/probe'], '{"n":2}'));
  validateResult(result({ sample: { key, status: 'ok', value: '{"n":1}' } }), 'verify');
  assert.ok(validSample({ key, status: 'timeout' }));
  assert.equal(validSample({ key, status: 'timeout', value: '{}' }), false);
  assert.equal(validSample({ key: 'x', status: 'timeout' }), false);
  for (const value of ['', '[]', '1', '{ "n": 1 }', '{"b":1,"a":2}', '{"a":1,"a":1}']) {
    assert.equal(validSample({ key, status: 'ok', value }), false, value);
  }
  rejects(result({ sample: { key, status: 'timeout' }, checks: [check] }), 'verify');
  rejects(result({ sample: { key, status: 'timeout' } }), 'observe');
});

test('a check keeps its limits and an unambiguous list of tests', () => {
  assert.ok(validCheck(check));
  assert.ok(validCheck({ ...check, exit: 255, test_selection: { count: 2, files: ['a', 'b'] } }));
  for (const bad of [
    { ...check, command: [] },
    { ...check, command: [' '] },
    { ...check, command: ['test', 'a\0'] },
    { ...check, command: Array.from({ length: 65 }, () => 'a') },
    { ...check, exit: 256 },
    { ...check, exit: -1 },
    { ...check, duration_ms: -1 },
    { ...check, output: 'あ'.repeat(5462) },
    { ...check, test_selection: { count: -1 } },
    { ...check, test_selection: { count: 1, files: ['a', 'b'] } },
    { ...check, test_selection: { count: 2, files: ['b', 'a'] } },
    { ...check, test_selection: { count: 2, files: ['a', 'a'] } },
    { ...check, test_selection: { count: 1, files: ['../a'] } },
  ]) {
    assert.equal(validCheck(bad), false, JSON.stringify(bad).slice(0, 200));
  }
  assert.equal(knownSelection(undefined), false);
  assert.equal(knownSelection({ count: 0 }), false);
  assert.ok(knownSelection({ count: 0, skipped: 1 }));
  assert.equal(completeSelection({ count: 1 }), false);
  assert.ok(completeSelection({ count: 1, files: ['a'] }));
});
