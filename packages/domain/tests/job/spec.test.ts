import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Spec } from '@sacty/contracts/job';

import { fail, lifetime, name, owner, validateSpec, validateStatus } from '../../src/job.js';

const id = 'a'.repeat(32);
const runtime = 'b'.repeat(32);
const spec = (changes: Partial<Spec> = {}): Spec => ({
  id,
  image: 'registry.example/worker:1',
  stage: 'plan',
  ttl_seconds: 60,
  ...changes,
});

test('a spec identifies one attempt and its environment', () => {
  for (const good of [
    spec(),
    spec({ runtime }),
    spec({ runtime, remote: true, instance: 'container-1' }),
    spec({ ttl_seconds: 7500 }),
    { ...spec(), runtime: undefined },
  ]) {
    validateSpec(good);
  }
  for (const bad of [
    null,
    {},
    { ...spec(), git_only: true },
    { ...spec(), id: undefined },
    { ...spec(), stage: 'other' },
    { ...spec(), ttl_seconds: '60' },
    { ...spec(), remote: 1 },
    spec({ id: 'A'.repeat(32) }),
    spec({ id: `${id}\n` }),
    spec({ ttl_seconds: 4 }),
    spec({ ttl_seconds: 7501 }),
    spec({ ttl_seconds: 5.5 }),
    spec({ remote: true }),
    spec({ instance: 'container-1' }),
    spec({ runtime: '' }),
    spec({ runtime, instance: '-v' }),
    spec({ image: '--privileged' }),
    spec({ image: 'worker latest' }),
  ]) {
    assert.throws(() => validateSpec(bad), Error, JSON.stringify(bad));
  }
});

test('the environment of a task owns the resources of its attempts', () => {
  assert.equal(owner(spec()), id);
  assert.equal(owner(spec({ runtime })), runtime);
  assert.equal(name(spec({ runtime })), `sacty-v2-${runtime}`);
  assert.equal(name(spec(), true), `sacty-v2-git-${id}`);
  assert.equal(lifetime(spec()), 60);
  assert.equal(lifetime(spec({ runtime })), 600);
  assert.equal(lifetime(spec({ runtime, ttl_seconds: 7500 })), 75_000);
  assert.equal(lifetime(spec({ runtime }), true), 180);
});

test('a status belongs to one attempt and carries a result only at the end', () => {
  const result = fail('timeout', '期限切れ');
  for (const good of [
    { id, phase: 'ready' },
    { id, phase: 'finished', result },
    { id, phase: 'running', passed_checks: 7, instance: 'pod.1' },
    { id, phase: 'lost', observed_reason: 'oom' },
    { id, phase: 'missing', observed_reason: 'oom' },
  ]) {
    validateStatus(good, id);
  }
  for (const bad of [
    null,
    { id: runtime, phase: 'ready' },
    { id, phase: 'done' },
    { id, phase: 'finished' },
    { id, phase: 'finished', result: {} },
    { id, phase: 'finished', result: { ...result, approved: true } },
    { id, phase: 'running', result },
    { id, phase: 'ready', passed_checks: 1 },
    { id, phase: 'running', passed_checks: 8 },
    { id, phase: 'running', passed_checks: -1 },
    { id, phase: 'finished', result, observed_reason: 'oom' },
    { id, phase: 'lost', observed_reason: 'disk' },
    { id, phase: 'ready', instance: 'a b' },
    { id, phase: 'ready', error: 'detail' },
  ]) {
    assert.throws(() => validateStatus(bad, id), Error, JSON.stringify(bad));
  }
});
