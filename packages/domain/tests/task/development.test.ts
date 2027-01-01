import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Attempt, Development, Task } from '@sacty/contracts/task';
import { canBind, continuedPaths, developmentKind, developmentRequest } from '../../src/task/development.js';
import { accepted, candidate } from '../project/support.js';
import { newTask } from './support.js';

const spec = { id: 'attempt', runtime: 'r1', image: 'worker', stage: 'respond' as const, ttl_seconds: 60 };
const running: Attempt = {
  spec,
  digest: 'd1',
  started: 1,
  deadline: 2,
  created: true,
  confirmed: true,
  dispatched: true,
};
const first = newTask({
  created_by: { id: 'a', name: 'Alice', source: 'service' },
  stage: 'respond',
  state: 'proposal',
  revision: 5,
  pin_digest: 'a'.repeat(64),
  definition: { url: 'https://github.com/example/context', digest: 'b'.repeat(64), commit: 'b'.repeat(40) },
  brief: {
    goal: '残数',
    criteria: ['通常は差を返す'],
    approach: ['下限を設定する'],
    excludes: [],
    question: '',
  },
});
const development: Development = {
  revision: 6,
  base_revision: 6,
  origins: [],
  proof: 'c'.repeat(64),
  changed: ['target'],
  conditions: {
    kind: 'plan',
    target: 'stock',
    repository: 'https://github.com/example/stock',
    branch: 'main',
    base: 'a'.repeat(40),
    context_commit: 'b'.repeat(40),
    backend: 'docker',
    environment: 'node',
    image: 'worker',
    checks: ['node --test'],
    conditional: 0,
    comparison: false,
    recipients: [],
  },
};
const bound: Task = {
  ...first,
  pin_revision: 6,
  input: { ...first.input, target: 'stock' },
  preference: 'plan',
  environment: accepted().task.environment,
  development,
};

test('development never takes over a workspace, edits, a failed snapshot, or a running response', () => {
  assert.equal(developmentKind(first), 'plan');
  assert.equal(developmentKind(bound), 'plan');
  const skipped: Partial<Task>[] = [
    { definition: undefined },
    { created_by: undefined },
    { pin_digest: undefined },
    { brief: undefined },
    { candidate: candidate('src/a') },
    { stage: 'implement' },
    { stage: 'verify' },
    { stage: 'decide' },
    { published_url: 'https://github.com/example/stock/pull/2' },
    { state: 'running' },
    { state: 'queued' },
    { active: running },
    { peers: [running] },
    { workspace: { spec, loaded: true, expires: 800 } },
    { state: 'blocked', problem: { code: 'snapshot', message: 'evidence unavailable' } },
  ];
  for (const diff of skipped)
    assert.equal(developmentKind({ ...bound, ...diff }), undefined, JSON.stringify(diff));
  assert.equal(developmentKind({ ...bound, development: undefined }), undefined);
  assert.equal(
    developmentKind({ ...bound, state: 'blocked', problem: { code: 'environment', message: 'missing' } }),
    'plan',
  );
});

test('binding is a narrow transition with its own version and the same origin', () => {
  assert.equal(canBind(first, bound), true);
  const rejected: Partial<Task>[] = [
    { pin_revision: 5 },
    { development: { ...development, revision: 5 } },
    { environment: undefined },
    { preference: 'research' },
    { stage: 'implement' },
    { candidate: candidate('src/a') },
    { peers: [running] },
    { definition: { ...first.definition!, url: 'https://github.com/example/other' } },
    { input: { ...first.input, target: 'other' } },
  ];
  for (const diff of rejected) assert.equal(canBind(first, { ...bound, ...diff }), false);
  assert.equal(canBind({ ...first, input: { ...first.input, target: 'other' } }, bound), false);
});

test('only registered names and the current revision can be submitted', () => {
  const request = { revision: 7, target: 'stock', backend: 'docker', environment: 'node' };
  assert.deepEqual(developmentRequest(request), request);
  for (const changes of [
    { revision: -1 },
    { revision: 1.5 },
    { preview: 'bad' },
    { backend: '../docker' },
    { environment: 'https://example.org' },
    { target: '' },
    { actor: 'Alice' },
    { mode: 'auto' },
    { command: ['ls'] },
    { repository: 'other' },
  ])
    assert.throws(() => developmentRequest({ ...request, ...changes }), JSON.stringify(changes));
});

test('the intersection of current and personal scope never widens an old request', () => {
  const input = { ...first.input, allowed_paths: ['src/stock', 'src/b', 'tests/stock'] };
  const permitted = ['src/stock/sub', 'src/bar', 'tests'];
  assert.deepEqual(continuedPaths({ input }, permitted), ['tests/stock', 'src/stock/sub']);
  assert.deepEqual(continuedPaths({ input, requested_paths: null }, permitted), undefined);
  assert.deepEqual(continuedPaths({ input, requested_paths: ['src/sales'] }, permitted), []);
  assert.deepEqual(continuedPaths({ input, requested_paths: ['src/sales'] }), ['src/sales']);
});
