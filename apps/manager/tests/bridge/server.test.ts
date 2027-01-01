import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

import type { Backend } from '@sacty/contracts/backend';
import type { Request, Spec, Status } from '@sacty/contracts/job';
import { SecretError } from '@sacty/config/secrets';
import { ExecutionError } from '@sacty/execution/errors';

import { failure, target } from '../support.js';
import { attempt, check, client, headers, path, send, start, token, verification } from './support.js';

/** Keeps one attempt, as a container engine does. */
class Memory implements Backend {
  readonly started: Request[] = [];
  #current: { spec: Spec; status: Status } | undefined;

  async ensure(spec: Spec): Promise<void> {
    this.#current ??= { spec, status: { id: spec.id, phase: 'ready' } };
  }

  async inspect(spec: Spec): Promise<Status> {
    return this.#find(spec)?.status ?? { id: spec.id, phase: 'missing' };
  }

  async submit(spec: Spec, request: Request): Promise<Status> {
    const current = this.#find(spec);
    if (current === undefined) throw new ExecutionError('missing');
    if (current.status.phase === 'ready') {
      this.started.push(request);
      const result = { checks: [check], usage: { input_tokens: 0, output_tokens: 0 } };
      current.status = { id: spec.id, phase: 'finished', result };
    }
    return current.status;
  }

  async remove(spec: Spec): Promise<void> {
    if (this.#find(spec) !== undefined) this.#current = undefined;
  }

  #find(spec: Spec): { spec: Spec; status: Status } | undefined {
    if (this.#current === undefined || isDeepStrictEqual(this.#current.spec, spec)) return this.#current;
    throw new ExecutionError('conflict');
  }
}

test('the existing client completes an attempt, and repeating a step changes nothing', async (t) => {
  const memory = new Memory();
  const backend = client(`127.0.0.1:${await start(t, memory)}`);
  assert.deepEqual(await backend.inspect(attempt), { id: attempt.id, phase: 'missing' });
  await backend.ensure(attempt);
  await backend.ensure(attempt);
  assert.deepEqual(await backend.inspect(attempt), { id: attempt.id, phase: 'ready' });

  await assert.rejects(backend.inspect({ ...attempt, stage: 'implement' }), failure('conflict'));
  await assert.rejects(backend.remove({ ...attempt, ttl_seconds: 91 }), failure('conflict'));

  const finished = await backend.submit(attempt, verification);
  assert.deepEqual(finished.result?.checks, [check]);
  assert.deepEqual(await backend.submit(attempt, verification), finished);
  assert.deepEqual(await backend.inspect(attempt), finished);
  assert.deepEqual(memory.started, [verification]);

  await backend.remove(attempt);
  await backend.remove(attempt);
  assert.equal((await backend.inspect(attempt)).phase, 'missing');
});

test('nothing is answered without exactly one valid token', async (t) => {
  const port = await start(t, target({}));
  const wrong = client(`127.0.0.1:${port}`, 'another-synthetic-token-only');
  await assert.rejects(wrong.ensure(attempt), SecretError);

  const without = headers().filter((line) => !line.startsWith('Authorization'));
  const credentials = [
    [],
    ['Authorization: Bearer'],
    [`Authorization: ${token}`],
    [`Authorization: Basic ${token}`],
    [`Authorization: Bearer ${token}x`],
    [`Authorization: Bearer ${token}`, `Authorization: Bearer ${token}`],
  ];
  for (const lines of credentials) {
    // An unknown path must look the same.
    for (const url of [path, '/unknown']) {
      const reply = await send(port, `GET ${url}`, [...without, ...lines]);
      assert.match(reply, /^HTTP\/1\.1 401 [^]*\r\n\r\nunauthorized\n$/, `${url} ${lines.join()}`);
    }
  }
});

test('only the published operations on the configured image reach the backend', async (t) => {
  const port = await start(t, target({}));
  const lines: [number, string][] = [
    [404, 'GET /v1/attempts'],
    [404, `GET ${path}?a=1`],
    [404, `GET ${path}/stop`],
    [404, 'POST /v2/ensure'],
    [405, `HEAD ${path}`],
    [405, `POST ${path}`],
    [405, `GET ${path}/start`],
    [400, 'GET /v1/attempts/unknown'],
    [400, `GET /v1/attempts/${'A'.repeat(32)}`],
  ];
  for (const [status, line] of lines) {
    assert.match(await send(port, line), new RegExp(`^HTTP/1\\.1 ${status} `), line);
  }
  assert.match(await send(port, `POST ${path}`), /\r\nAllow: GET, PUT, DELETE\r\n/);

  const replaced = (name: string, ...values: string[]): string[] => [
    ...headers().filter((line) => !line.startsWith(`${name}:`)),
    ...values.map((value) => `${name}: ${value}`),
  ];
  const targets = [
    replaced('X-Kouba-Image'),
    replaced('X-Kouba-Image', 'worker:other'),
    replaced('X-Kouba-Image', attempt.image, 'worker:other'),
    replaced('X-Kouba-Stage'),
    replaced('X-Kouba-Stage', 'publish'),
    replaced('X-Kouba-TTL'),
    replaced('X-Kouba-TTL', '4'),
    replaced('X-Kouba-TTL', '7501'),
    replaced('X-Kouba-TTL', '9e1'),
    replaced('X-Kouba-TTL', '90', '91'),
  ];
  for (const refused of targets) {
    assert.match(await send(port, `DELETE ${path}`, refused), /^HTTP\/1\.1 400 /, refused.join());
  }
});

test('a refusal also reaches a client that is still sending', async (t) => {
  const port = await start(t, target({}));
  const without = (name: string): string[] => headers().filter((line) => !line.startsWith(name));
  const cases: [number, string, string[]][] = [
    [401, `PUT ${path}`, without('Authorization')],
    [404, 'PUT /unknown', headers()],
    [405, `POST ${path}`, headers()],
    [400, `PUT ${path}`, without('X-Kouba-Stage')],
    [400, `PUT ${path}`, without('Content-Type')],
  ];
  // More than the server receives at once.
  const body = ' '.repeat(1024 * 1024);
  for (const [status, line, lines] of cases) {
    assert.match(await send(port, line, lines, body), new RegExp(`^HTTP/1\\.1 ${status} `), line);
  }
});

test('a body outside the contract starts nothing', async (t) => {
  const port = await start(t, target({}));
  const spec = JSON.stringify(attempt);
  const specs = [
    '',
    'null',
    `${spec}{}`,
    JSON.stringify({ ...attempt, ttl_seconds: 91 }),
    JSON.stringify({ ...attempt, runtime: '2'.repeat(32) }),
    `{"id":"${attempt.id}",${spec.slice(1)}`, // Duplicate the top-level key only.
    ' '.repeat(4096) + spec,
  ];
  for (const body of specs) {
    assert.match(await send(port, `PUT ${path}`, headers(), body), /^HTTP\/1\.1 400 /, body.trim());
  }

  const work = JSON.stringify(verification);
  const requests = [
    '',
    'null',
    `${work}{}`,
    JSON.stringify({ ...verification, id: '2'.repeat(32) }),
    JSON.stringify({ ...verification, stage: 'implement' }),
    JSON.stringify({ ...verification, timeout_seconds: attempt.ttl_seconds + 1 }),
    JSON.stringify({ ...verification, workspace: { digest: 'b'.repeat(64) } }),
    JSON.stringify({ ...verification, privileged: true }),
  ];
  for (const body of requests) {
    assert.match(await send(port, `POST ${path}/start`, headers(), body), /^HTTP\/1\.1 400 /, body);
  }

  const untyped = headers().filter((line) => !line.startsWith('Content-Type'));
  assert.match(await send(port, `PUT ${path}`, untyped, spec), /^HTTP\/1\.1 400 /);
  assert.match(await send(port, `POST ${path}/start`, untyped, work), /^HTTP\/1\.1 400 /);
});

test('a review only starts with a successful verification', async (t) => {
  const submit = async ({ id }: Spec): Promise<Status> => ({ id, phase: 'running' });
  const port = await start(t, target({ submit }));
  const review = {
    ...verification,
    stage: 'review',
    agent: { provider: 'claude' },
    credential: { mode: 'api-key', value: 'synthetic' },
    checks: [],
  };
  const input = { title: 'Title', request: '', criteria: ['Criterion'], lens: 'scope', patch: 'diff' };
  const cases: [number, object][] = [
    [400, input],
    [400, { ...input, evidence: [{ ...check, exit: 1 }] }],
    [400, { ...input, evidence: [check], lens: 'unknown' }],
    [200, { ...input, evidence: [check] }],
  ];
  for (const [status, value] of cases) {
    const body = JSON.stringify({ ...review, input: value });
    const reply = await send(port, `POST ${path}/start`, headers('review'), body);
    assert.match(reply, new RegExp(`^HTTP/1\\.1 ${status} `), body);
  }
});

test('the client learns the known cause of a failure but no detail', async (t) => {
  const cases: [Error, number, string][] = [
    [new ExecutionError('conflict', 'private'), 409, 'conflict'],
    [new ExecutionError('image', 'private'), 422, 'image'],
    [new ExecutionError('access', 'private'), 422, 'access'],
    [new ExecutionError('configuration', 'private'), 422, 'configuration'],
    [new ExecutionError('missing', 'private'), 502, 'unavailable'],
    [new ExecutionError('invalid', 'private'), 502, 'unavailable'],
    [new Error('private'), 502, 'unavailable'],
  ];
  for (const [error, status, code] of cases) {
    const inspect = async (): Promise<never> => {
      throw error;
    };
    const port = await start(t, target({ inspect }));
    await assert.rejects(client(`127.0.0.1:${port}`).inspect(attempt), failure(code));
    const reply = await send(port, `GET ${path}`);
    assert.match(reply, new RegExp(`^HTTP/1\\.1 ${status} `));
    assert.match(reply, /\r\nCache-Control: no-store\r\n/);
    assert.doesNotMatch(reply, /private/);
  }
});

test('a removal waits for a creation in progress, unless its caller has left', async (t) => {
  for (const [leaves, expected] of [
    [false, ['created', 'removed']],
    [true, ['created']],
  ] as const) {
    const calls: string[] = [];
    const entered = Promise.withResolvers<void>();
    const created = Promise.withResolvers<void>();
    const slow = target({
      ensure: async () => {
        entered.resolve();
        await created.promise;
        calls.push('created');
      },
      remove: async () => void calls.push('removed'),
    });
    const backend = client(`127.0.0.1:${await start(t, slow)}`);
    const caller = new AbortController();
    const ensuring = backend.ensure(attempt);
    await entered.promise;
    const removing = backend.remove(attempt, caller.signal);
    const settled = removing.then(
      () => 'removed',
      () => 'left',
    );
    // Long enough for the server to receive the removal, and to notice a closed connection.
    await sleep(50);
    if (leaves) caller.abort();
    await sleep(50);
    assert.deepEqual(calls, []);
    created.resolve();
    await ensuring;
    assert.equal(await settled, leaves ? 'left' : 'removed');
    await sleep(50);
    assert.deepEqual(calls, expected);
  }
});
