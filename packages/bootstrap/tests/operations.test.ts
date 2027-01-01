import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createService } from '@sacty/application/factory';
import type { Service } from '@sacty/application/service';
import { parseConfig } from '@sacty/config/load';
import type { Invocation, Operate, OperationRequest } from '@sacty/contracts/operations';
import type { Creator } from '@sacty/contracts/task';
import type { Backend } from '@sacty/contracts/backend';
import type { Result } from '@sacty/contracts/job';
import { openStore } from '@sacty/storage/index';
import { createPorts } from '../src/ports.js';
import { images, tempDir } from './support.js';

const by: Creator = { id: 'owner', name: 'Owner', source: 'local' };
const settings = `version: 1
defaults: {backend: local}
projects:
  manual: {source: notes}
providers:
  codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}
backends:
  local: {kind: docker, image: 'worker:test'}
operations:
  stock:
    project: manual
    backend: local
    label: "Stock A"
    effect: "Shown to readers"
    adapter: json-field
    resource: https://example.invalid/stock/1
    field: status
    route: standard
    secret: "op://test/stock/field"
    values: [open, closed]
`;

const initial = { value: 'open', version: '"1"' },
  changed = { value: 'closed', version: '"2"' };
const inspect = { outcome: 'current', reading: initial } as const;
async function setup(t: TestContext, port: Operate, answer?: string) {
  const root = await tempDir(t);
  const config = parseConfig(settings, root);
  let close = async () => {};
  t.after(() => close());
  const crash = { armed: false };
  const calls: Invocation[] = [];
  let clock = Date.now();
  const prompts: string[] = [];
  const work = new Map<string, Result | undefined>();
  const backend: Backend = {
    ensure: async ({ id }) => {
      work.set(id, undefined);
    },
    inspect: async ({ id }) => {
      const result = work.get(id);
      return result ? { id, phase: 'finished', result } : { id, phase: work.has(id) ? 'ready' : 'missing' };
    },
    submit: async ({ id }, { input }) => {
      prompts.push(input.request);
      assert.ok(answer);
      const result = {
        usage: { input_tokens: 10, output_tokens: 2 },
        response: {
          reason: '変更案です',
          answer,
          evidence: [{ source: '@request', quote: 'Stock A', line: 1, fact: '対象は Stock A' }],
          assumptions: [],
          unknowns: [],
        },
      };
      work.set(id, result);
      return { id, phase: 'finished', result };
    },
    remove: async ({ id }) => {
      work.delete(id);
    },
  };
  const restart = async () => {
    await close();
    const store = await openStore({ driver: 'sqlite', directory: join(root, 'state') });
    close = () => store.close();
    const ports = createPorts(config, store);
    const persist = store.save.bind(store);
    store.save = async (...args) => {
      const saved = await persist(...args);
      if (crash.armed && args[1].kind === 'operation_sending') {
        crash.armed = false;
        throw new Error('lost after commit');
      }
      return saved;
    };
    return createService({
      ...ports,
      images,
      now: () => clock,
      secrets: { ...ports.secrets, resolve: async () => 'synthetic' },
      execution: { ...ports.execution, open: async () => backend },
      operate: async (location, cmd, signal) => {
        calls.push(cmd);
        return port(location, cmd, signal);
      },
    });
  };
  const service = await restart();
  const list = await service.operations();
  assert.equal(list.length, 1);
  assert.doesNotMatch(JSON.stringify(list), /https:|op:\/\/|worker:test/);
  const request: OperationRequest = {
    connection: 'stock',
    binding: list[0]!.binding,
    instruction: '在庫受付を終了',
    intent: 'replace',
    value: 'closed',
  };
  return {
    service,
    config,
    crash,
    restart,
    calls,
    request,
    prompts,
    advance: () => {
      clock += 900000;
    },
  };
}
async function settle(service: Service, id: string) {
  await service.work(true);
  return service.get(id);
}

test('one accepted request, one write, immutable source and a separate correction', async (t) => {
  let current = initial;
  const { service, request, calls } = await setup(t, async (_, cmd) => {
    if (cmd.action === 'inspect') return { outcome: 'current', reading: current };
    assert.deepEqual(cmd.before, current);
    current = { value: cmd.value!, version: current === initial ? '"2"' : '"3"' };
    return { outcome: 'applied', reading: current };
  });
  const start = () => service.startOperation(request, 'a', by);
  const [{ id }, second] = await Promise.all([start(), start()]);
  assert.equal(second.id, id);
  const result = await settle(service, id);
  assert.equal(result.state, 'delivered', result.problem?.message);
  assert.equal(result.operation?.result, 'applied');
  assert.equal((await start()).id, id);
  await assert.rejects(service.startOperation({ ...request, value: 'open' }, 'a', by), { code: 'conflict' });
  const follow = await service.startOperation(
    { ...request, instruction: '受付を再開', value: 'open', previous: id },
    'b',
    by,
  );
  assert.equal((await settle(service, follow.id)).operation?.after?.value, 'open');
  assert.equal((await service.get(id)).operation?.after?.value, 'closed');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'replace', 'inspect', 'replace'],
  );
});

test('lost result + restart: read-only reconciliation and an exclusive pending slot', async (t) => {
  let visible = false;
  const world = await setup(t, async (_, cmd) =>
    cmd.action === 'inspect'
      ? inspect
      : visible
        ? { outcome: 'applied', reading: changed }
        : { outcome: 'unknown' },
  );
  const { service, request, calls } = world;
  const { id } = await service.startOperation(request, 'lost', by);
  const pending = await settle(service, id);
  assert.equal(pending.operation?.step, 'pending');
  await assert.rejects(service.decideOperation(id, { revision: pending.revision, action: 'cancel' }, by));
  await assert.rejects(service.decideOperation(id, { revision: pending.revision, action: 'retry' }, by));
  const next = await world.restart();
  const other = await next.startOperation(request, 'other', by);
  assert.equal((await settle(next, other.id)).operation?.step, 'retry');
  visible = true;
  await next.decideOperation(id, { revision: pending.revision, action: 'reconcile' }, by);
  assert.equal((await settle(next, id)).operation?.result, 'applied');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'replace', 'reconcile', 'reconcile'],
  );
  assert.equal(new Set(calls.slice(1).map((c) => c.key)).size, 1);
});

test('no retry on a premature negative read, fresh key only after absence is confirmed', async (t) => {
  let sent = 0;
  const world = await setup(t, async (_, cmd) => {
    if (cmd.action === 'inspect') return inspect;
    if (cmd.action === 'reconcile') return { outcome: 'not_applied' };
    return ++sent === 1 ? { outcome: 'unknown' } : { outcome: 'applied', reading: changed };
  });
  const { service, request, calls } = world;
  const { id } = await service.startOperation(request, 'timeout', by);
  const early = await settle(service, id);
  assert.equal(early.operation?.step, 'pending');
  world.advance();
  await service.decideOperation(id, { revision: early.revision, action: 'reconcile' }, by);
  const absent = await settle(service, id);
  assert.equal(absent.operation?.step, 'retry');
  assert.equal(sent, 1);
  await service.decideOperation(id, { revision: absent.revision, action: 'retry' }, by);
  assert.equal((await settle(service, id)).state, 'delivered');
  assert.equal(new Set(calls.filter((c) => c.action === 'replace').map((c) => c.key)).size, 2);
});

test('a competing edit forces a new reading and a decision bound to it', async (t) => {
  let conflict = false;
  const { service, request, calls } = await setup(t, async (_, cmd) => {
    if (cmd.action === 'inspect')
      return conflict ? { outcome: 'current', reading: { ...initial, version: '"2"' } } : inspect;
    if (!conflict) {
      conflict = true;
      return { outcome: 'conflict' };
    }
    return { outcome: 'applied', reading: { ...changed, version: '"3"' } };
  });
  const { id } = await service.startOperation(request, 'race', by);
  const updated = await settle(service, id);
  assert.equal(updated.operation?.step, 'question');
  const pick = { revision: updated.revision, action: 'replace', value: 'closed' } as const;
  await assert.rejects(service.decideOperation(id, { ...pick, value: 'wrong' }, by));
  await service.decideOperation(id, pick, by);
  await assert.rejects(service.decideOperation(id, pick, by), { code: 'conflict' });
  assert.equal((await settle(service, id)).state, 'delivered');
  assert.deepEqual(
    calls.map((c) => c.before?.version),
    [undefined, '"1"', undefined, '"2"'],
  );
});

test('changed registration, arbitrary destinations or a token from another page cannot be used', async (t) => {
  const { config, request, service, calls } = await setup(t, async () => inspect);
  await assert.rejects(
    service.startOperation({ ...request, url: 'https://example.invalid' } as OperationRequest, 'url', by),
  );
  await assert.rejects(service.startOperation({ ...request, value: 'unexpected' }, 'bad', by));
  const { id } = await service.startOperation(request, 'd', by);
  await service.step(id);
  config.operations!.stock!.resource += '/new';
  const stopped = await settle(service, id);
  assert.equal(stopped.operation?.step, 'retry');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect'],
  );
});

test('withdrawal before drafting keeps the reading away from the model', async (t) => {
  const { service, config, prompts, calls, request } = await setup(t, async () => inspect, 'closed');
  const { binding, connection, instruction } = request;
  const { id } = await service.startOperation(
    { binding, connection, intent: 'suggest', instruction },
    'withdraw',
    by,
  );
  await service.step(id);
  assert.equal((await service.get(id)).operation?.step, 'interpret');
  delete config.operations!.stock;
  const record = await settle(service, id);
  assert.equal(record.state, 'blocked');
  assert.equal(record.problem?.code, 'revoked');
  assert.deepEqual(prompts, []);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect'],
  );
});

for (const intent of ['inspect', 'suggest', 'replace'] as const) {
  test(intent + ' never treats an unconfirmed AI answer as permission', async (t) => {
    const { service, request, calls, prompts } = await setup(t, async () => inspect, 'closed');
    const { connection, binding } = request;
    const { id } = await service.startOperation(
      { intent, connection, binding, instruction: 'この行を整理して' },
      'ask',
      by,
    );
    const record = await settle(service, id);
    assert.equal(record.operation?.step, intent === 'replace' ? 'question' : 'done', record.problem?.message);
    assert.equal(prompts.length, intent === 'inspect' ? 0 : 1);
    assert.doesNotMatch(prompts.join(''), /https:|op:\/\/|standard/);
    assert.deepEqual(
      calls.map((c) => c.action),
      ['inspect'],
    );
    if (intent !== 'inspect') assert.equal(record.operation?.proposed, 'closed');
  });
}

test('if the process stops between the atomic claim and dispatch a new process only reads', async (t) => {
  const world = await setup(t, async (_, cmd) => (cmd.action === 'inspect' ? inspect : { outcome: 'unknown' }));
  const { service, calls, request, crash } = world;
  const { id } = await service.startOperation(request, 'before-dispatch', by);
  await service.step(id);
  crash.armed = true;
  await assert.rejects(service.step(id), /lost after commit/);
  const stored = await service.get(id);
  assert.equal(stored.operation?.step, 'pending');
  assert.equal(stored.state, 'queued');
  const next = await world.restart();
  assert.equal((await settle(next, id)).operation?.step, 'pending');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'reconcile'],
  );
});

test('cancel before a write is durable, even while the first read is in flight', async (t) => {
  const read = Promise.withResolvers<void>(),
    go = Promise.withResolvers<void>();
  const { service, calls, request } = await setup(t, async () => {
    read.resolve();
    await go.promise;
    return inspect;
  });
  const { id, revision } = await service.startOperation(request, 'slow', by);
  const result = service.step(id);
  await read.promise;
  try {
    await service.decideOperation(id, { revision, action: 'cancel' }, by);
  } finally {
    go.resolve();
  }
  await assert.rejects(result, { code: 'conflict' });
  assert.equal((await service.get(id)).state, 'canceled');
  const second = await service.startOperation(request, 'prepared', by);
  await service.step(second.id);
  const ready = await service.get(second.id);
  assert.equal(ready.operation?.step, 'prepare');
  await service.decideOperation(ready.id, { revision: ready.revision, action: 'cancel' }, by);
  await service.work(true);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'inspect'],
  );
});

test('only one of a queued cancellation and the intent commit wins', async (t) => {
  const { service, request, calls } = await setup(t, async (_, cmd) =>
    cmd.action === 'inspect' ? inspect : { outcome: 'applied', reading: changed },
  );
  const { id } = await service.startOperation(request, 'concurrent', by);
  await service.step(id);
  const { revision } = await service.get(id);
  const race = await Promise.allSettled([
    service.step(id),
    service.decideOperation(id, { revision, action: 'cancel' }, by),
  ]);
  assert.ok(race.some((r) => r.status === 'fulfilled'));
  const record = await service.get(id);
  assert.ok(['canceled', 'delivered'].includes(record.state));
  assert.equal(calls.filter((c) => c.action === 'replace').length, record.state === 'canceled' ? 0 : 1);
});

test('reconcile after a display or image change but never move the write to a different target', async (t) => {
  let found = false;
  const { service, request, config, calls } = await setup(t, async (_, cmd) =>
    cmd.action === 'inspect'
      ? inspect
      : found
        ? { outcome: 'applied', reading: changed }
        : { outcome: 'unknown' },
  );
  const { id } = await service.startOperation(request, 'recover', by);
  let record = await settle(service, id);
  assert.equal(record.operation?.step, 'pending');
  const original = config.operations!.stock!.resource;
  config.operations!.stock!.resource += '/moved';
  await service.decideOperation(id, { revision: record.revision, action: 'reconcile' }, by);
  record = await settle(service, id);
  assert.equal(record.operation?.step, 'pending');
  assert.equal(calls.length, 3);
  config.operations!.stock!.resource = original;
  config.operations!.stock!.label = 'New name';
  config.backends!.local!.image = 'worker:latest';
  found = true;
  await service.decideOperation(id, { revision: record.revision, action: 'reconcile' }, by);
  assert.equal((await settle(service, id)).operation?.result, 'applied');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'replace', 'reconcile', 'reconcile'],
  );
});

test('an inconclusive write may only release its own slot after a human check and the quiet period', async (t) => {
  const { service, request, calls, advance } = await setup(t, async (_, cmd) =>
    cmd.action === 'inspect' ? inspect : { outcome: 'unknown' },
  );
  const { id } = await service.startOperation(request, 'unresolved', by);
  const record = await settle(service, id);
  const release = {
    revision: record.revision,
    action: 'abandon',
    verified: true,
    attempt: record.operation!.attempt!.key,
  } as const;
  await assert.rejects(service.decideOperation(id, release, by), { code: 'action' });
  advance();
  await assert.rejects(service.decideOperation(id, { ...release, attempt: 'e'.repeat(64) }, by));
  const result = await service.decideOperation(id, release, by);
  assert.equal(result.state, 'canceled');
  assert.equal(result.operation?.unresolved, true);
  assert.equal(result.operation?.result, undefined);
  const { connection, binding, instruction } = request;
  const read = { connection, binding, instruction };
  const fresh = await service.startOperation({ ...read, intent: 'inspect' }, 'inspect-again', by);
  assert.equal((await settle(service, fresh.id)).operation?.result, 'read');
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'replace', 'reconcile', 'inspect'],
  );
});

test('a human selected the exact value in the instruction, and cited evidence is checked before dispatch', async (t) => {
  const { service, request, calls } = await setup(
    t,
    async (_, cmd) => (cmd.action === 'inspect' ? inspect : { outcome: 'applied', reading: changed }),
    'closed',
  );
  const { connection, binding } = request;
  const { id } = await service.startOperation(
    { connection, binding, instruction: '「closed」に更新してください。', intent: 'replace' },
    'literal',
    by,
  );
  const result = await settle(service, id);
  assert.equal(result.operation?.result, 'applied', result.problem?.message);
  assert.deepEqual(
    calls.map((c) => c.action),
    ['inspect', 'replace'],
  );
  assert.equal(result.workspace, undefined);
});
