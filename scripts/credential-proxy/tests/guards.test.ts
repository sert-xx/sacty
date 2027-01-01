import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import { digest } from '@sacty/contracts/digest';
import {
  alias,
  basic,
  example,
  mockEndpoint,
  order,
  replacement,
  synthetic,
  upstream,
} from '../demo/fixture.js';
import { alternate } from '../demo/alternate.js';
import { provisionFixture, reference, withMockVault } from '../demo/host.js';
import { provision } from '../credential.js';
import { address } from '../confluence.js';
import { describe, revision, type Command } from '../contract.js';
import { listen } from '../http.js';
import { session, type Access } from '../runtime.js';
import { pageTool } from '../tool.js';
import { Journal } from '../journal.js';

async function arrange(t: TestContext) {
  const token = synthetic();
  const { service, close } = await upstream(token);
  t.after(close);
  const task = order(service.url);
  const journal = () => {
    const log = new Journal(':memory:');
    t.after(() => log.close());
    return log;
  };
  const direct = mockEndpoint(service.url, token);
  const proxy = await listen(direct);
  t.after(proxy.close);
  const remote: Access = { mode: 'external', port: proxy.port };
  return { token, task, direct, remote, journal, service, port: proxy.port };
}

test('the same name on another site cannot authorize even one read, including through a direct route', async (t) => {
  const a = await arrange(t);
  const b = await arrange(t);
  for (const access of [a.remote, { mode: 'disabled' as const, direct: a.direct }]) {
    for (const task of [
      b.task,
      { ...a.task, instruction: { ...a.task.instruction, link: b.task.previous.url } },
      { ...a.task, instruction: { ...a.task.instruction, link: a.task.previous.url + '&pageId=42' } },
    ]) {
      const run = session(task, access, a.journal());
      assert.equal((await run.execute('inspect')).outcome, 'mismatch');
      assert.equal((await run.execute('replace', replacement)).outcome, 'mismatch');
    }
  }
  assert.deepEqual([a.service.calls.length, b.service.calls.length], [0, 0]);
});

test('absent route, missing direct credential, or offline proxy never selects another path', async (t) => {
  const { task, service, journal, direct } = await arrange(t);
  const stopped = await listen(direct);
  await stopped.close();
  for (const access of [
    undefined,
    { mode: 'disabled' as const },
    { mode: 'standard' as const, port: stopped.port },
    { mode: 'external' as const, port: stopped.port },
  ]) {
    assert.equal((await session(task, access, journal()).execute('replace', replacement)).outcome, 'not_sent');
  }
  assert.equal(service.calls.length, 0);
  const absent = mockEndpoint(service.url, synthetic());
  const rejected = await listen(absent);
  t.after(rejected.close);
  const operation = session(task, { mode: 'standard', port: rejected.port }, journal());
  const result = await operation.execute('replace', replacement);
  assert.equal(result.outcome, 'denied');
  assert.equal(service.calls.length, 1);
  assert.equal(service.writes.length, 0);
});

test('a redirect or echoed credential is not followed, printed, or handed to the agent', async (t) => {
  const a = await arrange(t);
  const b = await arrange(t);
  for (const mode of ['standard', 'external', 'disabled'] as const) {
    const access: Access = mode === 'disabled' ? { mode, direct: a.direct } : { mode, port: a.port };
    const tool = pageTool(session(a.task, access, a.journal()));
    for (const status of [302, 401, 503]) {
      a.service.before = () => ({
        status,
        headers: { Location: b.service.url + '/later' },
        body: { why: basic(a.token), secret: a.token },
      });
      const result = await tool.call({ action: 'replace', connection: alias, document: replacement });
      assert.ok(result?.isError);
      assert.ok(!result.text.includes(basic(a.token)) && !result.text.includes(a.token));
    }
  }
  assert.equal(a.service.writes.length, 0);
  assert.equal(b.service.calls.length, 0);
});

test('registration and wire formats reject URL overrides, request headers and ambiguous JSON', async (t) => {
  const { port, task, journal, service, remote } = await arrange(t);
  const reg = example(service.url);
  assert.throws(() =>
    address({ ...reg, previous: { ...reg.previous, url: 'https://elsewhere.invalid/page/81' } }),
  );
  assert.throws(() => address({ ...reg, target: { ...reg.target, mock_url: 'http://192.0.2.1:9000' } }));
  const tool = pageTool(session(task, remote, journal()));
  assert.equal(
    await tool.call({ connection: alias, action: 'replace', document: replacement, url: service.url }),
    undefined,
  );
  const c: Command = {
    action: 'replace',
    connection: alias,
    base: revision(reg.previous),
    destination: describe(task.address).destination,
    intent: digest('a'),
    document: replacement,
  };
  const url = 'http://127.0.0.1:' + port + '/v1/operations';
  for (const body of [
    JSON.stringify({ ...c, headers: { Authorization: 'extra' } }),
    JSON.stringify({ ...c, url: service.url }),
    JSON.stringify({ ...c, document: { ...replacement, html: '<b>' } }),
    JSON.stringify(c).replace('{', '{"intent":"same",'),
    JSON.stringify({ ...c, connection: '../other' }),
  ]) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(response.status, 400);
  }
  for (const header of ['origin', 'cookie', 'authorization']) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [header]: 'ignore' },
      body: JSON.stringify(c),
    });
    assert.equal(response.status, 403);
  }
  assert.equal(service.calls.length, 0);
});

test('an interrupted HTTP call that may still be sending cannot be retried, even when a read reports the old version', async (t) => {
  const { task, service, journal, direct } = await arrange(t);
  const observed: string[] = [];
  const remote = createServer((req, res) => {
    void (async () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET') return res.end(JSON.stringify(await direct.describe()));
      let body = '';
      for await (const chunk of req) body += chunk;
      observed.push(req.url ?? '');
      if (req.url === '/v1/operations') return req.socket.destroy();
      res.end(JSON.stringify(await direct.invoke(JSON.parse(body), true)));
    })().catch(() => res.destroy());
  });
  remote.listen(0, '127.0.0.1');
  await once(remote, 'listening');
  t.after(() => {
    remote.close();
    remote.closeAllConnections();
  });
  const addr = remote.address();
  assert.ok(addr && typeof addr !== 'string');
  const run = session(task, { mode: 'external', port: addr.port }, journal());
  assert.equal((await run.execute('replace', replacement)).outcome, 'unknown');
  assert.equal((await run.execute('reconcile')).outcome, 'unknown');
  assert.equal((await run.execute('retry')).outcome, 'unknown');
  assert.deepEqual(observed, ['/v1/operations', '/v1/operations/reconcile']);
  assert.equal(service.writes.length, 0);
});

test('simultaneous tool calls and an attempted route swap cannot issue two updates', async (t) => {
  const { task, remote, journal, direct, service } = await arrange(t);
  const db = journal();
  const run = session(task, remote, db);
  const attempts = await Promise.all(Array.from({ length: 5 }, () => run.execute('replace', replacement)));
  assert.ok(attempts.some((result) => result.outcome === 'applied'));
  const moved = session(task, { mode: 'disabled', direct }, db);
  assert.equal((await moved.execute('replace', replacement)).outcome, 'unknown');
  assert.equal(service.writes.length, 1);
});

test('the mock 1Password account resolves only its fixed reference, never a name in an agent request', async () => {
  let received: Uint8Array | undefined;
  await provisionFixture(async (chunk) => {
    assert.match(Buffer.from(chunk).toString(), /^e4test-[0-9a-f]{48}$/);
    received = chunk;
  });
  assert.ok(received && received.every((byte) => byte === 0));
  const refs = new Map([[alias, reference]]);
  let sent = 0;
  await assert.rejects(
    provision(
      refs,
      'op://vault/another/field',
      async () => {
        sent++;
      },
      async () => assert.fail(),
    ),
    /接続名/,
  );
  await assert.rejects(
    withMockVault(
      () =>
        provision(refs, alias, async () => {
          sent++;
        }),
      true,
    ),
    (error: Error) =>
      !JSON.stringify([error.message, error.cause]).includes('mock-') && !error.message.includes(reference),
  );
  assert.equal(sent, 0);
  await provisionFixture(async () => {
    sent++;
  });
  assert.equal(sent, 1);
});

test('the replacement HTTP sidecar must attest to this document, operation and edition', async (t) => {
  for (const change of [
    'wrong-version',
    'wrong-edition',
    'old-content',
    'wrong-text',
    'other-operation',
    'extra-fields',
  ]) {
    const { task, service, journal, direct, token } = await arrange(t);
    const proxy = await listen({
      describe: direct.describe,
      async invoke(command, lookup) {
        const result = await direct.invoke(command, lookup);
        if (result.outcome !== 'applied') throw new Error();
        switch (change) {
          case 'wrong-version':
            return { ...result, version: '9' };
          case 'wrong-edition':
            return { ...result, edition: '0'.repeat(20) };
          case 'old-content':
            return { ...result, body_hash: task.previous.body_hash };
          case 'wrong-text':
            return { ...result, text_hash: digest('other') };
          case 'other-operation':
            return { ...result, operation: digest('other') };
          default:
            return { ...result, details: basic(token) };
        }
      },
    });
    t.after(proxy.close);
    const runtime = session(task, { mode: 'external', port: proxy.port }, journal());
    const result = await runtime.execute('replace', replacement);
    assert.equal(result.outcome, 'unknown', change);
    assert.ok(!JSON.stringify(result).includes(basic(token)));
    assert.equal((await runtime.execute('retry')).outcome, 'unknown');
    assert.equal(service.writes.length, 1);
  }
});

test('restarting both HTTP implementations after a lost reply requires no new PUT', async (t) => {
  for (const mode of ['standard', 'external'] as const) {
    const { task, service, journal, direct, token } = await arrange(t);
    const db = journal();
    const serve = mode === 'standard' ? listen : alternate;
    const initial = await serve(direct);
    service.after = (call, reply) => (call.method === 'PUT' ? { drop: true } : reply);
    const access = { mode, port: initial.port };
    try {
      assert.equal((await session(task, access, db).execute('replace', replacement)).outcome, 'unknown');
    } finally {
      await initial.close();
    }
    assert.equal((await session(task, access, db).execute('reconcile')).outcome, 'unknown');
    const next = await serve(mockEndpoint(service.url, token), initial.port);
    t.after(next.close);
    assert.equal((await session(task, access, db).execute('reconcile')).outcome, 'applied');
    assert.equal(service.writes.length, 1);
  }
});

test('an existing edit after a lost response is never replaced, even with the requested words', async (t) => {
  const { task, remote, journal, service } = await arrange(t);
  service.after = (call, reply) => (call.method === 'PUT' ? { drop: true } : reply);
  const run = session(task, remote, journal());
  assert.equal((await run.execute('replace', replacement)).outcome, 'unknown');
  service.stored.body += '<p>human</p>';
  service.stored.version++;
  assert.equal((await run.execute('reconcile')).outcome, 'unknown');
  assert.equal((await run.execute('retry')).outcome, 'unknown');
  assert.equal(service.writes.length, 1);
});

test('an unchanged document is verified without advancing a page version', async (t) => {
  const { task, remote, journal, service } = await arrange(t);
  const operation = session(task, remote, journal());
  const verified = await operation.execute('replace', task.original);
  assert.ok(verified.outcome === 'applied');
  assert.equal(verified.version, task.previous.version);
  assert.equal((await operation.execute('reconcile')).outcome, 'applied');
  assert.equal(service.writes.length, 0);
});

test('a formatting mistake never occupies the durable operation or prevents correction', async (t) => {
  const { task, remote, journal, service } = await arrange(t);
  const run = session(task, remote, journal());
  for (const change of [
    { ...replacement, intro: replacement.intro + ' ' },
    { ...replacement, sections: [{ heading: ' 述語', paragraphs: ['通常の処理'] }] },
    { ...replacement, sections: [{ heading: '述語', paragraphs: ['通常の処理　'] }] },
  ])
    assert.equal((await run.execute('replace', change)).outcome, 'rejected');
  assert.equal(service.calls.length, 0);
  assert.equal((await run.execute('replace', replacement)).outcome, 'applied');
  assert.equal(service.writes.length, 1);
});

test('a denied account needs a fresh lookup before a successful retry of its one operation', async (t) => {
  const { task, remote, service, journal } = await arrange(t);
  const live = service.before;
  service.before = () => ({ status: 401 });
  const run = session(task, remote, journal());
  assert.equal((await run.execute('replace', replacement)).outcome, 'denied');
  assert.equal(service.writes.length, 0);
  service.before = live;
  assert.equal((await run.execute('reconcile')).outcome, 'not_applied');
  assert.equal(service.writes.length, 0);
  assert.equal((await run.execute('retry')).outcome, 'applied');
  assert.equal(service.writes.length, 1);
});

test('when a delayed PUT appears at retry time, only that exact edition can resolve a conflict', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { task, remote, service, journal } = await arrange(t);
  const live = service.before;
  service.before = (call) => (call.method === 'PUT' ? { drop: true } : live(call));
  const run = session(task, remote, journal());
  assert.equal((await run.execute('replace', replacement)).outcome, 'unknown');
  t.mock.timers.tick(65_001);
  assert.equal((await run.execute('reconcile')).outcome, 'not_applied');
  // The first PUT finally arrives, just after we read the old version.
  const sent = service.writes[0].body as { body: { value: string } };
  service.stored.body = sent.body.value;
  service.stored.version++;
  service.before = live;
  assert.equal((await run.execute('retry')).outcome, 'applied');
  assert.equal(service.writes.length, 1);
});

test('a forwarded sharing parameter cannot provide a second page or a new host', async (t) => {
  const { task, remote, service, journal } = await arrange(t);
  const link = service.url + '/wiki/spaces/DEMO/pages/' + task.previous.id + '/guide?atlOrigin=test';
  const inspect = (url: string) =>
    session({ ...task, instruction: { ...task.instruction, link: url } }, remote, journal()).execute('inspect');
  assert.equal((await inspect(link)).outcome, 'current');
  assert.equal((await inspect(link + '&pageId=1')).outcome, 'mismatch');
  assert.equal((await inspect(link.replace(service.url, 'https://unrelated.invalid'))).outcome, 'mismatch');
  assert.ok(service.calls.every((call) => !call.path.includes('atlOrigin')));
});

test('no proxy accepts compressed, malformed or oversized input in place of a command', async (t) => {
  const { task, direct, service } = await arrange(t);
  const body = JSON.stringify({
    action: 'replace',
    connection: alias,
    destination: describe(task.address).destination,
    base: revision(task.previous),
    intent: digest('wire'),
    document: { ...replacement, intro: 'old' },
  });
  const malformed = Buffer.from(body);
  malformed[malformed.indexOf('"old"') + 1] = 0xff;
  for (const serve of [listen, alternate]) {
    const proxy = await serve(direct);
    t.after(proxy.close);
    const url = 'http://127.0.0.1:' + proxy.port + '/v1/operations';
    for (const [data, headers] of [
      [body, { 'content-encoding': 'gzip' }],
      [malformed, {}],
      [body + ' '.repeat(65537), {}],
    ] as const) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: data,
      }).catch(() => undefined);
      assert.ok(!res || !res.ok);
    }
  }
  assert.equal(service.calls.length, 0);
});
