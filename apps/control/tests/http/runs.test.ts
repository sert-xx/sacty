import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import { standardConfig } from '@sacty/config/load';
import type { Config } from '@sacty/contracts/config';
import type { Catalog } from '@sacty/contracts/task';

import { localHeaders, recorder, service, start } from './support.js';

const run = 'd'.repeat(64);
const input = { project: 'stock', title: '残数の下限', environment: 'node', run };
const headers = { ...localHeaders, 'Idempotency-Key': 'request-1' };

test('the catalog tells the image of each environment without its registry', async (t) => {
  const config: Config = {
    ...standardConfig(),
    projects: {
      stock: {
        path: '/private/stock',
        branch: 'main',
        checks: [],
        environments: ['node'],
        max_files: 0,
        max_lines: 0,
      },
    },
    environments: {
      node: { image: `private.test:5000/private/node:22@sha256:${'a'.repeat(64)}` },
      hidden: { image: 'private.test/hidden:1' },
    },
    backends: { local: { kind: 'docker', image: 'private.test/worker:dev' } },
  };
  const send = await start(t, { service: service({ current: async () => ({ config, revision: 1 }) }) });
  const reply = await send({ line: 'GET /api/catalog', headers: localHeaders });
  const { projects } = JSON.parse(reply.body) as Catalog;
  const { base, environments } = projects.stock.runs?.local ?? {};
  assert.deepEqual([base?.name, base?.tag, base?.digest], ['worker', 'dev', undefined]);
  const { name, tag, digest } = environments?.node ?? {};
  assert.deepEqual([name, tag, digest], ['node', '22', 'a'.repeat(12)]);
  assert.doesNotMatch(reply.body, /private|hidden/);
});

test('the value to confirm the images with reaches the service, and only as text', async (t) => {
  const { calls, service: recorded } = recorder({ id: '1' });
  const send = await start(t, { service: recorded });
  assert.equal((await send({ line: 'POST /api/tasks', body: input, headers })).status, 201);
  const creator = { id: 'local', name: 'ローカル利用者', source: 'local' };
  assert.deepEqual(calls, [['create', input, 'request-1', creator]]);
  for (const damaged of [null, 1, [run]]) {
    const body = { ...input, run: damaged };
    assert.equal((await send({ line: 'POST /api/tasks', body, headers })).status, 400);
  }
  assert.equal(calls.length, 1);
});

test('an outdated choice is a conflict that tells what to do', async (t) => {
  const message = 'イメージが、確認した後に更新されました';
  const create = async (): Promise<never> => {
    throw new ApplicationError('conflict', message);
  };
  const send = await start(t, { service: service({ create }) });
  const reply = await send({ line: 'POST /api/tasks', body: input, headers });
  assert.deepEqual([reply.status, JSON.parse(reply.body)], [409, { error: message }]);
});
