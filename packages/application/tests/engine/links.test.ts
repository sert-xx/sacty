import assert from 'node:assert/strict';
import test from 'node:test';
import { browserLinks, ticketLink } from '@sacty/contracts/services';
import { serviceChoices, ticketSites } from '@sacty/domain/services';
import { captureServices, currentServices, recordCalls } from '../../src/operations/links.js';
import { newTask } from '../support.js';
import { consultationInput } from '../../src/engine/consultation.js';
import { attempt, configured, createWorld, pinned } from './step-support.js';

const url = 'https://sample.atlassian.net';
const input = { ...newTask().input, request: '在庫に該当するページを探して更新してください' };
function setup(write = true) {
  const world = createWorld(),
    config = configured();
  config.services = {
    wiki: {
      url: url + '/wiki',
      projects: ['stock'],
      route: 'standard',
      token: 'env:EXAMPLE',
      email: 'owner@example.com',
    },
    hidden: { url, projects: ['other'], route: 'disabled' },
  };
  config.jira = {
    tickets: { url, edition: 'cloud', projects: ['stock'], token: 'env:JIRA', spaces: ['STOCK'] },
  };
  world.outside.settings = async () => ({ config, revision: 0 });
  const [{ name, binding }] = serviceChoices(config);
  const grant = { name, binding, write };
  const work = captureServices(config, input, [grant]);
  return { world, config, work, grant };
}

test('ticket links only suggest imports and cannot expand the runtime service list', () => {
  const { config } = setup();
  const sites = ticketSites(config);
  const [link] = browserLinks('チケット ' + url + '/browse/STOCK-37を確認');
  assert.equal(ticketLink(link, sites, 'stock')?.id, 'STOCK-37');
  for (const other of [
    url + '/browse/OTHER-7',
    url + '.invalid/browse/STOCK-37',
    'https://user@sample.atlassian.net/browse/STOCK-37',
  ])
    assert.equal(ticketLink(other, sites, 'stock'), undefined);
  assert.deepEqual(
    serviceChoices(config).map((s) => s.name),
    ['wiki'],
  );
  assert.doesNotMatch(JSON.stringify([serviceChoices(config), sites]), /EXAMPLE|env:|owner@|standard/);
});
test('no URL or external I/O at intake, credentials and routing stay out of the worker request', async () => {
  const { world, config, work, grant } = setup();
  assert.deepEqual(work, { grants: [grant] });
  const task = await world.keep({ input, service_work: work });
  const result = await consultationInput(world.deps, {
    task,
    pinned,
    settings: { config, revision: 0 },
    slots: 1,
  });
  assert.deepEqual(result.input.services, [
    { name: 'wiki', project: 'stock', url: url + '/wiki', write: true },
  ]);
  for (const grants of [[], [grant, grant], [{ ...grant, binding: 'old' }], [{ ...grant, name: 'hidden' }]])
    assert.throws(() => captureServices(config, input, grants), { code: 'conflict' });
  for (const mode of ['research', 'epic', 'plan', 'page'] as const)
    assert.throws(() => captureServices(config, { ...input, mode }, [grant]), { code: 'conflict' });
});
test('plan gets the catalog read-only, revocation stops only the affected task', async () => {
  const { world, config, work } = setup(false);
  const task = await world.keep({ input: { ...input, mode: 'plan' }, service_work: work });
  const turn = { task, pinned, settings: { config, revision: 0 }, slots: 1 };
  const result = await consultationInput(world.deps, turn);
  assert.equal(result.input.mode, 'plan');
  assert.equal(result.input.services?.[0].write, false);
  delete config.services;
  await assert.rejects(consultationInput(world.deps, turn), { code: 'sharing' });
});
test('a receipt is scoped to the dispatched attempt and cannot silently override an unknown outcome', async () => {
  const { world, work, config } = setup();
  const active = attempt('a');
  work.attempt = active.spec.id;
  const task = structuredClone(await world.keep({ input, service_work: work, state: 'running', active }));
  const change = { name: 'wiki', method: 'PUT', status: 200 };
  assert.throws(() => recordCalls(task, [{ ...change, name: 'hidden' }]), { code: 'invalid' });
  assert.throws(() => recordCalls(task, undefined), { code: 'sharing' });
  assert.throws(() => recordCalls(task, [{ ...change, status: 0 }]), { code: 'sharing' });
  assert.equal(task.service_work?.calls?.[0].status, 0);
  task.active = attempt('b');
  assert.throws(() => currentServices(config, task, 'ask'), { code: 'sharing' });
  assert.throws(() => recordCalls(task, [change]), { code: 'invalid' });
  assert.equal(task.service_work?.calls?.[0].status, 0);
});
test('a later consultation is read-only and retains earlier receipts', async () => {
  const { world, work, config } = setup();
  const active = attempt('a');
  work.attempt = active.spec.id;
  const task = structuredClone(await world.keep({ input, service_work: work, state: 'running', active }));
  const put = { name: 'wiki', method: 'PUT', status: 204 };
  recordCalls(task, [put]);
  task.active = attempt('b');
  assert.equal(currentServices(config, task, 'ask')[0].write, false);
  assert.throws(() => recordCalls(task, [put]), { code: 'invalid' });
  recordCalls(task, []);
  assert.deepEqual(task.service_work?.calls, [put]);
});
