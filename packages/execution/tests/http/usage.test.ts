import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Request, Result, Spec, Status, Usage } from '@sacty/contracts/job';

import { HttpBackend } from '../../src/http.js';
import { attempt, bound, failure, image, json, recorder, request, serve } from './support.js';
import type { Received } from './support.js';

/**
 * Stands for a manager or runtime from before the details. These are the fields
 * that it knew, so a later field must never be added here.
 */
const earlier = {
  request: [
    'agent',
    'carry_corrections',
    'checks',
    'collect_failures',
    'context',
    'credential',
    'discovery',
    'files',
    'format',
    'id',
    'input',
    'probe_input',
    'progress',
    'stage',
    'timeout_seconds',
    'version',
    'workspace',
  ],
  usage: ['input_tokens', 'output_tokens', 'reported_usd'],
};

const totals: Usage = { input_tokens: 10, output_tokens: 3 };
const detailed: Usage = {
  ...totals,
  details: { status: 'reported', models: [{ model: 'claude-opus-5-6', tokens: { input: 10, output: 3 } }] },
};

interface Side {
  name: string;
  spec: Spec;
  connect: (url: string) => HttpBackend;
  /** Finds the request in the body of a submission. */
  sent: (body: string) => Request;
  /** The body that returns a status. */
  wrap: (status: Status) => unknown;
}

const sides: Side[] = [
  {
    name: 'manager',
    spec: { ...bound, stage: 'plan' },
    connect: (base_url) =>
      new HttpBackend({ kind: 'manager', workspace: 'task', image, base_url }, async () => assert.fail()),
    sent: (body) => (JSON.parse(body) as { request: Request }).request,
    wrap: (status) => ({ status }),
  },
  {
    name: 'single attempts',
    spec: { ...attempt, stage: 'plan' },
    connect: (base_url) =>
      new HttpBackend({ kind: 'http', image, base_url, secret: 'service' }, async () => 'synthetic-token'),
    sent: (body) => JSON.parse(body) as Request,
    wrap: (status) => status,
  },
];

/** A request that starts an agent. */
function planning(spec: Spec): Request {
  const { context, files, id, stage, timeout_seconds, version, workspace } = request(spec);
  return {
    version,
    id,
    stage,
    timeout_seconds,
    files,
    context,
    ...(workspace && { workspace }),
    agent: { provider: 'claude' },
    credential: { mode: 'api-key', value: 'synthetic' },
    input: { title: '件数', request: '', criteria: ['負数を表示しない'] },
  };
}

function finished({ id, instance }: Spec, usage: Usage): Status {
  const result: Result = { problem: { code: 'timeout', message: '期限切れ' }, usage };
  return { id, phase: 'finished', ...(instance !== undefined && { instance }), result };
}

async function answering(
  t: TestContext,
  { connect }: Side,
  received: Received[],
  answer: (body: string) => [number, unknown],
): Promise<HttpBackend> {
  const url = await serve(
    t,
    recorder(received, (response, { body }) => json(response, ...answer(body))),
  );
  return connect(url);
}

for (const side of sides) {
  const { name, sent, spec, wrap } = side;
  const plain = planning(spec);
  const asking: Request = { ...plain, usage_details: true };

  test(`${name}: the wish and the details pass unchanged`, async (t) => {
    const received: Received[] = [];
    const backend = await answering(t, side, received, () => [200, wrap(finished(spec, detailed))]);
    assert.deepEqual((await backend.submit(spec, asking)).result?.usage, detailed);
    assert.deepEqual((await backend.inspect(spec)).result?.usage, detailed);
    assert.deepEqual(sent(received[0].body), asking);
  });

  test(`${name}: an earlier version refuses the wish, and the same attempt goes on without it`, async (t) => {
    const received: Received[] = [];
    const backend = await answering(t, side, received, (body) => {
      const known = Object.keys(sent(body)).every((field) => earlier.request.includes(field));
      return known ? [200, wrap(finished(spec, totals))] : [400, { error: 'invalid' }];
    });
    await assert.rejects(backend.submit(spec, asking), failure('invalid'));
    assert.deepEqual((await backend.submit(spec, plain)).result?.usage, totals);
    const [refused, accepted] = received.map(({ body }) => sent(body));
    assert.deepEqual(refused, { ...accepted, usage_details: true });
  });

  test(`${name}: a relay that drops the details leaves a valid result`, async (t) => {
    const kept = Object.fromEntries(
      Object.entries(detailed).filter(([field]) => earlier.usage.includes(field)),
    ) as unknown as Usage;
    const backend = await answering(t, side, [], () => [200, wrap(finished(spec, kept))]);
    assert.deepEqual((await backend.submit(spec, asking)).result?.usage, totals);
  });

  test(`${name}: details of an unknown form are refused as a whole`, async (t) => {
    const later = { ...detailed, details: { ...detailed.details, currency: 'usd' } } as Usage;
    const backend = await answering(t, side, [], () => [200, wrap(finished(spec, later))]);
    await assert.rejects(backend.inspect(spec), failure('invalid'));
  });
}
