import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDecisions } from '@sacty/application/decisions';
import type { Decisions } from '@sacty/application/service';
import type { Detail, Task } from '@sacty/contracts/task';
import { actions } from '@sacty/domain/task';

import { localHeaders, service, start } from './support.js';

const id = '1'.repeat(32);
const target = `POST /api/tasks/${id}/actions`;

/** A verified change that is decided on GitHub. */
const judged: Task = {
  id,
  revision: 5,
  created: 0,
  updated: 0,
  input: {
    project: 'stock',
    title: '残数',
    request: '残数の下限を 0 にする',
    mode: 'quick',
    context: 'base',
    backend: 'local',
    lenses: ['acceptance'],
  },
  state: 'ready',
  stage: 'decide',
  base: 'b'.repeat(40),
  excluded: 0,
  context_digest: 'c'.repeat(64),
  github: 'example/stock',
  pr_first: true,
  branch: 'main',
  demo: false,
  agent_names: { decide: 'lead' },
  max_reworks: 2,
  reworks: 0,
  retries: 0,
  runs: 0,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  candidate: { id: 'c', digest: 'd'.repeat(64), paths: ['src/a'], added: 1, deleted: 0, summary: '下限' },
};

/** The real rules. Whatever goes further than reading the task fails the request with another status. */
function decisions(task: Task): Decisions {
  const unexpected = async (): Promise<never> => assert.fail('unexpected operation');
  return createDecisions({
    tasks: {
      get: async () => ({ task, key: 'key', input_hash: 'hash' }),
      find: unexpected,
      list: unexpected,
      create: unexpected,
      save: unexpected,
      read: unexpected,
      confirm: unexpected,
      pinned: unexpected,
    },
    settings: unexpected,
    execution: { open: unexpected, publisher: () => assert.fail('unexpected operation') },
    github: { issue: unexpected, publish: unexpected },
    now: () => 0,
  });
}

test('a change that is decided on GitHub cannot be approved through the API', async (t) => {
  // Only the method makes the difference.
  assert.ok(actions({ ...judged, pr_first: undefined }).includes('accept'));
  for (const state of ['ready', 'publishing', 'published'] as const) {
    const send = await start(t, { service: service(decisions({ ...judged, state })) });
    const reply = await send({ line: target, body: { kind: 'accept', revision: 5 }, headers: localHeaders });
    assert.equal(reply.status, 409, state);
    assert.doesNotMatch(reply.body, /更新されました/, 'the revision is the current one');
  }
});

test('a client reads the method and the pull request, but supplies neither', async (t) => {
  const shown: Detail = {
    task: {
      ...judged,
      state: 'published',
      published_url: 'https://github.com/example/stock/pull/7',
      pr_head: 'e'.repeat(40),
      pr_status: 'open',
    },
    history: [],
    actions: ['reconcile'],
    decision: { verdict: 'pending' },
  };
  const send = await start(t, { service: service({ detail: async () => shown }) });
  const reply = await send({ line: `GET /api/tasks/${id}`, headers: localHeaders });
  assert.deepEqual(JSON.parse(reply.body), shown);

  const cases: [string, object][] = [
    ['POST /api/tasks', { project: 'stock', title: '残数', pr_first: true }],
    [target, { kind: 'publish', revision: 5, pr_first: true }],
    [target, { kind: 'reconcile', revision: 5, pr_status: 'merged' }],
    [target, { kind: 'reconcile', revision: 5, pr_head: 'f'.repeat(40) }],
  ];
  for (const [line, body] of cases) {
    const refused = await send({ line, body, headers: localHeaders });
    assert.equal(refused.status, 400, JSON.stringify(body));
  }
});

test('preparing work accepts selectors, never an actor, commands, a mode or a publication destination', async (t) => {
  const line = `POST /api/tasks/${id}/develop`;
  const body = { revision: 5, target: 'shop', backend: 'local', environment: 'node', preview: 'a'.repeat(64) };
  let calls = 0;
  const send = await start(t, {
    service: service({
      develop: async (taskId, request, creator) => {
        calls++;
        assert.equal(taskId, id);
        assert.deepEqual(request, body);
        assert.ok(creator.id);
        return { kind: 'prepared', task: judged };
      },
    }),
  });
  for (const extra of [
    { by: 'me' },
    { approve: true },
    { mode: 'quick' },
    { checks: ['install'] },
    { pr_first: true },
    { repository: 'other' },
    { target: 1 },
  ]) {
    assert.equal((await send({ line, body: { ...body, ...extra }, headers: localHeaders })).status, 400);
  }
  assert.equal(calls, 0);
  const reply = await send({ line, body, headers: localHeaders });
  assert.equal(reply.status, 200, reply.body);
  assert.deepEqual(JSON.parse(reply.body), { kind: 'prepared', task: judged });
  assert.equal(calls, 1);
});
