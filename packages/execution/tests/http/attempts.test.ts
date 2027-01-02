import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ServiceSetupError } from '@sacty/contracts/backend';
import { SecretError } from '@sacty/config/secrets';
import type { Secrets } from '@sacty/config/secrets';
import type { Backend as BackendConfig } from '@sacty/contracts/config';

import { HttpBackend } from '../../src/http.js';
import {
  apiRequest,
  attempt,
  bound,
  commit,
  failure,
  image,
  json,
  recorder,
  request,
  serve,
} from './support.js';
import type { Received } from './support.js';

const token = 'synthetic-token';

const provided: Secrets = async (ref) => {
  assert.equal(ref, 'service');
  return token;
};

function connect(base_url: string, config: Partial<BackendConfig> = {}, secrets = provided): HttpBackend {
  return new HttpBackend({ kind: 'http', image, base_url, secret: 'service', ...config }, secrets);
}

/** The code prevents a retry. The fixed message reveals neither the value nor the cause. */
function credentialFailure(error: unknown): boolean {
  assert.ok(error instanceof SecretError && 'code' in error);
  assert.equal(error.code, 'access');
  assert.equal(error.message, new SecretError().message);
  assert.equal(error.cause, undefined);
  return true;
}

test('every operation identifies the attempt and authenticates', async (t) => {
  const received: Received[] = [];
  const status = { id: attempt.id, phase: 'running' };
  const url = await serve(
    t,
    recorder(received, (response, { method }) => {
      if (method === 'GET' || method === 'POST') json(response, 200, status);
      else response.writeHead(204).end();
    }),
  );
  const backend = connect(`${url}/base/`);
  await backend.ensure(attempt);
  assert.deepEqual(await backend.inspect(attempt), status);
  assert.deepEqual(await backend.submit(attempt, request(attempt)), status);
  await backend.remove(attempt);

  const path = `/base/v1/attempts/${attempt.id}`;
  assert.deepEqual(
    received.map(({ method, url: target, body }) => [
      method,
      target,
      body === '' ? undefined : JSON.parse(body),
    ]),
    [
      ['PUT', path, attempt],
      ['GET', path, undefined],
      ['POST', `${path}/start`, request(attempt)],
      ['DELETE', path, undefined],
    ],
  );
  for (const { headers, body } of received) {
    assert.equal(headers.authorization, `Bearer ${token}`);
    assert.equal(headers['x-kouba-stage'], 'verify');
    assert.equal(headers['x-kouba-image'], image);
    assert.equal(headers['x-kouba-ttl'], '90');
    assert.equal(headers['content-type'], body === '' ? undefined : 'application/json');
  }
});

test('each status has one meaning, and remote text is never shown', async (t) => {
  const cases: [string, number, string][] = [
    ['conflict', 409, 'private'],
    ['image', 422, '{"code":"image"}'],
    ['access', 422, '{"code":"permission"}'],
    ['configuration', 422, '{"code":"configuration"}'],
    ['invalid', 422, '{"code":"unknown"}'],
    ['invalid', 422, '{"code":"not_dispatched"}'],
    ['invalid', 422, '{"code":"image","message":"private"}'],
    ['invalid', 422, 'x'.repeat(1025)],
    ['unavailable', 429, 'private'],
    ['unavailable', 502, 'private'],
    ['invalid', 404, 'private'],
    ['invalid', 307, ''],
    ['invalid', 200, '{}'],
  ];
  for (const [code, status, body] of cases) {
    const url = await serve(t, (_request, response) => {
      response.writeHead(status, { location: '/other' }).end(body);
    });
    await assert.rejects(connect(url).ensure(attempt), failure(code), `${status} ${body}`);
  }
  for (const status of [401, 403]) {
    const url = await serve(t, (_request, response) => {
      response.writeHead(status).end('private');
    });
    await assert.rejects(connect(url).ensure(attempt), credentialFailure);
  }
});

test('an unusable secret is not a lost connection, and nothing is sent', async (t) => {
  const received: Received[] = [];
  const url = await serve(
    t,
    recorder(received, (response) => json(response, 200, {})),
  );
  const unusable: Secrets[] = [
    () => Promise.reject(new SecretError()),
    () => Promise.reject(new Error('private')),
    // A header cannot carry this character.
    () => Promise.resolve(`${token}\u3042`),
  ];
  for (const secrets of unusable) {
    const backend = connect(url, {}, secrets);
    await assert.rejects(backend.ensure(attempt), credentialFailure);
    await assert.rejects(backend.inspect(attempt), credentialFailure);
    await assert.rejects(backend.submit(attempt, request(attempt)), credentialFailure);
    await assert.rejects(backend.remove(attempt), credentialFailure);
  }
  assert.equal(received.length, 0);
});

test('a check without an exit code is not a success', async (t) => {
  const check = { command: ['node', '--test'], output: '', truncated: false, duration_ms: 1 };
  for (const incomplete of [check, { ...check, exit: null }]) {
    const usage = { input_tokens: 0, output_tokens: 0 };
    const status = { id: attempt.id, phase: 'finished', result: { checks: [incomplete], usage } };
    const url = await serve(t, (_request, response) => json(response, 200, status));
    await assert.rejects(connect(url).inspect(attempt), failure('invalid'));
  }
});

test('the token is only sent over a protected connection', () => {
  for (const url of ['http://service.example', 'https://user@service.example', 'service.example', '']) {
    assert.throws(() => connect(url), failure('configuration'), url);
  }
  assert.throws(() => connect('https://service.example', { secret: '' }), failure('configuration'));
  assert.throws(() => connect('https://service.example', { workspace: 'task' }), failure('configuration'));
});

test('a separate service neither shares an environment nor publishes', async () => {
  const backend = connect('https://service.example');
  await assert.rejects(backend.load(bound, { commit, files: {} }), failure('configuration'));
  await assert.rejects(backend.ensure(bound), failure('configuration'));
  const publication = { id: '3'.repeat(32), github: 'example/project', branch: 'main', base: commit };
  await assert.rejects(
    backend.publish({ ...publication, issue: 0, title: 'a', message: 'a', patch: 'a', body: '' }),
    failure('configuration'),
  );
});

test('only start with services recognizes an explicit refusal before launch', async (t) => {
  const url = await serve(t, (_req, res) => res.writeHead(422).end('{"code":"not_dispatched"}'));
  const spec = { ...attempt, stage: 'respond' as const };
  await assert.rejects(connect(url).submit(spec, apiRequest(spec)), ServiceSetupError);
  await assert.rejects(connect(url).submit(attempt, request(attempt)), failure('invalid'));
});
