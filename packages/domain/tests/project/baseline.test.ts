import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Baseline } from '@sacty/contracts/task';

import { baselineKey, canReuseBaseline, createBaseline, preflight, provesBaseline } from '../../src/project.js';
import { accepted, type Accepted, candidate, check } from './support.js';

const passing = () => [check(['node', '--test']), check(['lint'])];

test('a preflight only runs before the first change', () => {
  const { task } = accepted();
  assert.ok(task.environment);
  const checking = { ...task, stage: 'verify' as const, environment: { ...task.environment, checking: true } };
  assert.equal(preflight(checking), true);
  assert.equal(preflight({ ...checking, environment: task.environment }), false);
  assert.equal(preflight({ ...checking, stage: 'implement' }), false);
  assert.equal(preflight({ ...checking, candidate: candidate('src/a.ts') }), false);
  assert.equal(preflight({ ...checking, inspecting: true }), false);
});

test('the key changes with everything that can influence the checks', () => {
  const { task, pinned } = accepted();
  const key = baselineKey(task, pinned);
  const other = accepted();
  other.task.id = '9'.repeat(32);
  other.task.input.title = '別の依頼';
  other.pinned.project.source = 'local';
  assert.equal(baselineKey(other.task, other.pinned), key);

  const changes: Record<string, (value: Accepted) => void> = {
    base: ({ task }) => (task.base = 'e'.repeat(40)),
    context: ({ task }) => (task.context_digest = 'e'.repeat(64)),
    'backend name': ({ task }) => (task.input.backend = 'other'),
    backend: ({ pinned }) => (pinned.backend.network = 'none'),
    image: ({ pinned }) => (pinned.backend.image = 'web:next'),
    environment: ({ pinned }) => (pinned.environment = { image: 'web:stable' }),
    checks: ({ pinned }) => pinned.project.checks.reverse(),
    'source paths': ({ pinned }) => (pinned.project.source_paths = ['src']),
    branch: ({ pinned }) => (pinned.project.branch = 'release'),
  };
  for (const [name, change] of Object.entries(changes)) {
    const changed = accepted();
    change(changed);
    assert.notEqual(baselineKey(changed.task, changed.pinned), key, name);
  }
});

test('a baseline records a failure but no gap', () => {
  const { task, pinned } = accepted();
  assert.deepEqual(createBaseline(task, pinned, passing()), {
    owner: task.id,
    key: baselineKey(task, pinned),
    checks: passing(),
    passed: true,
  });
  const failed = check(['node', '--test'], 1);
  assert.equal(createBaseline(task, pinned, [failed]).passed, false);
  assert.equal(createBaseline(task, pinned, [check(['node', '--test']), check(['lint'], 127)]).passed, false);

  assert.throws(() => createBaseline(task, pinned, []), /不足/);
  assert.throws(() => createBaseline(task, pinned, [...passing(), check(['extra'])]), /不足/);
  assert.throws(() => createBaseline(task, pinned, passing().slice(0, 1)), /完了していません/);
  assert.throws(() => createBaseline(task, pinned, passing().toReversed()), /一致しません/);
  assert.throws(() => createBaseline(task, pinned, [failed, check(['lint'])]), /一致しません/);
  assert.throws(() => createBaseline(task, pinned, [{ ...failed, exit: -1 }]), /一致しません/);
});

test('a baseline hides the command and the output of an inspection', () => {
  const { task, pinned } = accepted();
  pinned.project.inspections = [{ check: 2, title: '書式', scope: '全体', impact: '読みにくい' }];
  const { checks } = createBaseline(task, pinned, passing());
  assert.deepEqual(checks[0], passing()[0]);
  assert.deepEqual(checks[1].command, ['点検 2　書式（コマンド非表示）']);
  assert.doesNotMatch(checks[1].output, /private-log/);
});

test('only a passed baseline of the same setup is reused', () => {
  const { task, pinned } = accepted();
  const earlier = { ...accepted().task, id: '9'.repeat(32) };
  const proof = createBaseline(earlier, pinned, passing());
  assert.equal(provesBaseline(task, pinned, earlier, proof), true);

  const forged: Record<string, Partial<Baseline>> = {
    owner: { owner: task.id },
    key: { key: 'f'.repeat(64) },
    failed: { passed: false },
    'missing check': { checks: passing().slice(0, 1) },
    'failed check': { checks: [passing()[0], check(['lint'], 1)] },
    'other check': { checks: [passing()[0], check(['other'])] },
  };
  for (const [name, change] of Object.entries(forged)) {
    assert.equal(provesBaseline(task, pinned, earlier, { ...proof, ...change }), false, name);
  }
  const moved = { ...earlier, base: 'e'.repeat(40) };
  assert.equal(provesBaseline(task, pinned, moved, proof), false);
  const foreign = { ...earlier, input: { ...earlier.input, project: 'other' } };
  assert.equal(provesBaseline(task, pinned, foreign, proof), false);
  assert.equal(provesBaseline(task, pinned, { ...earlier, environment: undefined }, proof), false);
});

test('a tag or an inspection prevents the reuse', () => {
  const { task, pinned } = accepted();
  assert.equal(canReuseBaseline(task, pinned), true);
  const inspections = [{ check: 1, title: '試験', scope: '全体', impact: '不具合' }];
  const inspected = { ...pinned, project: { ...pinned.project, inspections } };
  assert.equal(canReuseBaseline(task, inspected), false);
  assert.ok(task.environment);
  task.environment.resolved = { reference: 'web:stable', id: 'web:stable' };
  assert.equal(canReuseBaseline(task, pinned), false);
  assert.equal(provesBaseline(task, pinned, task, createBaseline(task, pinned, passing())), false);
  delete task.environment.resolved;
  assert.equal(canReuseBaseline(task, pinned), false);
});
