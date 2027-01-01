import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import { standardConfig } from '@sacty/config/load';
import type { Catalog, ProjectPreview } from '@sacty/contracts/task';

import { trackChecks } from '../../src/http/checks.js';
import { localHeaders, service, start } from './support.js';

const url = 'https://git.example.org/team/stock.git';
const config = { ...standardConfig(), registrations: { stock: url } };
const current = async () => ({ config, revision: 0 });
const preview: ProjectPreview = {
  url,
  commit: 'c'.repeat(40),
  digest: 'd'.repeat(64),
  definition: {
    name: '在庫管理',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {},
  },
  preview: 'e'.repeat(64),
  warnings: ['AI の接続先がありません'],
};

test('a preview is sent as it is, and the list then shows what was found', async (t) => {
  const asked: string[] = [];
  const previewProject = async (name: string): Promise<ProjectPreview> => {
    asked.push(name);
    return preview;
  };
  const send = await start(t, { service: service({ current, previewProject }) });
  const list = async (): Promise<Catalog['registered']> => {
    const reply = await send({ line: 'GET /api/catalog', headers: localHeaders });
    return (JSON.parse(reply.body) as Catalog).registered;
  };
  assert.deepEqual(await list(), { stock: { url } });
  assert.deepEqual(asked, [], 'the list never waits for Git');

  const reply = await send({ line: 'GET /api/projects/stock/preview', headers: localHeaders });
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body), preview);
  assert.deepEqual(asked, ['stock']);
  const registered = await list();
  assert.ok(registered);
  const { checked, ...rest } = registered.stock;
  assert.deepEqual(rest, { url });
  assert.deepEqual([checked?.title, checked?.commit, checked?.fault], ['在庫管理', preview.commit, undefined]);

  assert.equal((await send({ line: 'GET /api/projects/stock/preview' })).status, 401);
  assert.equal(asked.length, 1);
});

test('a failure replaces the earlier outcome, but an interruption tells nothing', async () => {
  let outcome: unknown = preview;
  const previewProject = async (): Promise<ProjectPreview> => {
    if (outcome instanceof Error) throw outcome;
    return outcome as ProjectPreview;
  };
  const checks = trackChecks({ current, previewProject }, () => 5);
  const { signal } = new AbortController();
  await checks.preview('stock', signal);

  outcome = new DOMException('synthetic', 'TimeoutError');
  await assert.rejects(checks.preview('stock', signal), { name: 'TimeoutError' });
  assert.deepEqual(checks.latest.get('stock'), { at: 5, title: '在庫管理', commit: preview.commit });

  for (const [code, expected] of [
    ['external', 'unreachable'],
    ['scope', 'invalid'],
  ] as const) {
    outcome = new ApplicationError(code, '理由');
    await assert.rejects(checks.preview('stock', signal), { code });
    assert.deepEqual(checks.latest.get('stock'), { at: 5, fault: { code: expected, message: '理由' } });
  }
  await assert.rejects(checks.preview('unknown', signal), { code: 'scope' });
  assert.deepEqual([...checks.latest.keys()], ['stock'], 'only registered names are kept');
});
