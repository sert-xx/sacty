import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';

import { digest } from '@sacty/contracts/digest';
import type { Request, Result, Spec, Status } from '@sacty/contracts/job';
import { validateResult } from '@sacty/domain/job';

import { Runtime, type RuntimeOptions } from '../../src/runtime.js';
import { AttemptServer } from '../../src/server.js';
import { sample } from '../prompt/requests.js';
import { ControlledRuns, success } from './support.js';

const runtimeId = 'e'.repeat(32);
const [first, second] = ['1', '2'].map((digit) => digit.repeat(32));

const explained: Result = {
  ...success,
  usage: { ...success.usage, details: { status: 'reported', models: [{ tokens: { output: 3 } }] } },
};

/** A runtime with a loaded base. */
async function open(options: Partial<RuntimeOptions> = {}) {
  const runs = new ControlledRuns();
  const defaults: RuntimeOptions = {
    id: runtimeId,
    origin: 'local',
    run: runs.run,
    fetchSnapshot: () => assert.fail('nothing to fetch'),
    childrenEnded: async () => true,
  };
  const runtime = new Runtime({ ...defaults, ...options }, new AbortController().signal);
  const source = { commit: 'c'.repeat(40), files: {} };
  const { manifest } = await runtime.exchange({ runtime: runtimeId, attempt: first, source });
  assert.ok(manifest);
  const workspace = { digest: digest(manifest) };
  const request = (id: string, asking: boolean): Request => {
    const plain: Request = { ...sample('implement'), id, files: {}, workspace };
    return asking ? { ...plain, usage_details: true } : plain;
  };
  const submit = async (value: Request): Promise<Status> => {
    const reply = await runtime.exchange({ runtime: runtimeId, attempt: value.id, request: value });
    assert.ok(reply.status, reply.error);
    return reply.status;
  };
  return { request, runs, submit };
}

test('sending an attempt again with or without the wish neither fails nor starts it twice', async () => {
  for (const asking of [true, false]) {
    const { request, runs, submit } = await open();
    const [sent, again] = [request(first, asking), request(first, !asking)];
    for (const value of [sent, again, sent]) assert.equal((await submit(value)).phase, 'running');
    assert.equal(runs.calls.length, 1);
    // The request that started the work decides what is returned.
    assert.equal(runs.calls[0].request.usage_details, asking ? true : undefined);

    const result = asking ? explained : success;
    runs.calls[0].finish(result);
    await turn();
    for (const value of [again, sent]) assert.deepEqual((await submit(value)).result, result);
    assert.equal(runs.calls.length, 1);

    const other = { ...again, input: { ...again.input, title: '別の依頼' } };
    await assert.rejects(submit(other), /conflict/);
  }
});

test('the server of a single attempt treats the wish in the same way', async () => {
  const request = sample('implement');
  const spec: Spec = { id: request.id, stage: 'implement', image: 'worker', ttl_seconds: 60 };
  const runs = new ControlledRuns();
  const server = new AttemptServer(spec, runs.run, new AbortController().signal);
  server.submit({ ...request, usage_details: true });
  assert.equal(server.submit(request).phase, 'running');
  runs.calls[0].finish(explained);
  await server.idle();
  assert.deepEqual(server.submit(request).result, explained);
  assert.equal(runs.calls.length, 1);
});

test('a run that breaks off is unknown, and only if somebody asks', async () => {
  const { request, submit } = await open({ run: () => Promise.reject(new Error('private')) });
  for (const [id, asking, expected] of [
    [first, true, { status: 'unreported' }],
    [second, false, undefined],
  ] as const) {
    await submit(request(id, asking));
    await turn();
    const { result } = await submit(request(id, asking));
    validateResult(result, 'implement');
    assert.equal(result.problem?.code, 'process');
    assert.deepEqual(result.usage.details, expected);
  }
});

test('leftover processes discard the work but not its usage', async () => {
  const { request, runs, submit } = await open({ childrenEnded: async () => false });
  await submit(request(first, true));
  runs.calls[0].finish(explained);
  await turn();
  const { result } = await submit(request(first, true));
  assert.equal(result?.problem?.code, 'residual_process');
  assert.deepEqual(result?.usage, explained.usage);

  // Nothing starts next to them any more.
  const { result: refused } = await submit(request(second, true));
  validateResult(refused, 'implement');
  assert.deepEqual(refused.usage.details, { status: 'unstarted' });
  assert.equal(runs.calls.length, 1);
});
