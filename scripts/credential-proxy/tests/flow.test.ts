import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { respond } from '../../../apps/runtime/src/sources/protocol.js';
import { externalPolicy } from '../../../apps/runtime/src/prompt/external.js';
import { alias, basic, mockEndpoint, order, replacement, synthetic, upstream } from '../demo/fixture.js';
import { listen } from '../http.js';
import { alternate } from '../demo/alternate.js';
import { Journal } from '../journal.js';
import { session, type Access, type Assignment } from '../runtime.js';
import { createGuide, instructions, pageTool } from '../tool.js';

const routes = ['standard', 'external', 'disabled'] as const;
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-tool-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const token = synthetic();
  const remote = await upstream(token);
  t.after(remote.close);
  const { service } = remote;
  const target = order(service.url);
  const direct = mockEndpoint(service.url, token);
  const proxy = await listen(direct);
  t.after(proxy.close);
  const external = await alternate(direct);
  t.after(external.close);
  const access = (mode: (typeof routes)[number]): Access =>
    mode === 'disabled' ? { mode, direct } : { mode, port: mode === 'standard' ? proxy.port : external.port };
  function open(connection: Access | undefined, input: Assignment = target, name = 'journal') {
    const journal = new Journal(join(dir, name + '.db'));
    let closed = false;
    const close = () => {
      if (!closed) journal.close();
      closed = true;
    };
    t.after(close);
    const runtime = session(input, connection, journal);
    return { runtime, close, tool: pageTool(runtime), prompt: instructions(runtime) };
  }
  return { dir, token, service, target, open, access };
}

test('a single guide, connection name and MCP tool in every mode, without a site or a credential', async (t) => {
  const { dir, token, open, access, service } = await fixture(t);
  const work = routes.map((route) => open(access(route)));
  for (const { prompt, tool } of work) {
    assert.equal(prompt, work[0].prompt);
    assert.deepEqual(tool.definition, work[0].tool.definition);
    assert.ok(prompt.includes(alias));
    for (const hidden of [
      token,
      basic(token),
      service.url,
      '127.0.0.1',
      'op://',
      'external',
      'disabled',
      'standard',
    ])
      assert.ok(!JSON.stringify([prompt, tool.definition]).includes(hidden));
  }
  const guide = await createGuide(dir);
  for (const file of ['AGENTS.md', 'CLAUDE.md'])
    assert.equal(await readFile(join(guide, file), 'utf8'), externalPolicy + '\n');
});

for (const mode of routes) {
  test(mode + ' reads the original, then updates one verified page over the same MCP operation', async (t) => {
    const { open, access, service, token } = await fixture(t);
    const { tool } = open(access(mode));
    const run = async (args: object) => {
      const response = await respond(
        JSON.stringify({
          id: 1,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { name: 'sacty_page', arguments: { connection: alias, ...args } },
        }),
        tool,
      );
      assert.ok(
        response &&
          !response.includes(token) &&
          !response.includes(basic(token)) &&
          !response.includes(service.url),
      );
      return JSON.parse(JSON.parse(response).result.content[0].text);
    };
    const prior = await run({ action: 'inspect' });
    assert.equal(prior.outcome, 'current');
    assert.match(prior.material.intro, /ほかのページも更新/);
    assert.equal(service.writes.length, 0);
    assert.equal((await run({ action: 'replace', document: replacement })).outcome, 'applied');
    assert.equal(service.writes.length, 1);
    assert.equal(service.stored.version, 8);
    assert.match(service.stored.body, /残数は 0/);
    assert.ok(service.calls.every(({ headers }) => headers.authorization === basic(token)));
    assert.equal((await run({ action: 'replace', document: replacement })).outcome, 'applied');
    assert.equal(service.writes.length, 1);
  });
  test(mode + ' checks before writing and refuses concurrent changes and drafts', async (t) => {
    const { open, access, service, target } = await fixture(t);
    const original = { ...service.stored };
    for (const change of ['new-version', 'manual-edit', 'draft', 'moved', 'during-put']) {
      service.page = { ...original };
      service.draft = undefined;
      if (change === 'new-version') service.stored.version++;
      if (change === 'manual-edit') service.stored.body += '<table/>';
      if (change === 'draft') service.draft = { ...original, body: 'draft' };
      if (change === 'moved') service.stored.parent = '13';
      if (change === 'during-put')
        service.before = ({ method }) => (method === 'PUT' ? { status: 409 } : undefined);
      const { runtime } = open(access(mode), { ...target, request: change });
      assert.equal((await runtime.execute('replace', replacement)).outcome, 'conflict', change);
      assert.equal(service.writes.length, change === 'during-put' ? 1 : 0);
    }
  });
  test(
    mode + ' a lost response survives a replacement worker, a changed proposal never replays the write',
    async (t) => {
      const { open, access, service } = await fixture(t);
      service.after = ({ method }, reply) => (method === 'PUT' ? { drop: true } : reply);
      const initial = open(access(mode));
      assert.equal((await initial.runtime.execute('replace', replacement)).outcome, 'unknown');
      initial.close();
      const { runtime } = open(access(mode));
      assert.equal((await runtime.execute('replace', { ...replacement, intro: 'rerun' })).outcome, 'mismatch');
      assert.equal((await runtime.execute('reconcile')).outcome, 'applied');
      assert.equal((await runtime.execute('retry')).outcome, 'applied');
      assert.equal(service.writes.length, 1);
      service.stored.version++;
      const later = await runtime.execute('reconcile');
      assert.equal(later.outcome, 'unknown');
      assert.equal(later.confirmed_before, true);
      assert.equal(service.writes.length, 1);
    },
  );
  test(mode + ' retries only after an explicit reconciliation proves the original is unchanged', async (t) => {
    const { open, access, service } = await fixture(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    let drops = 1;
    const initial = service.before;
    service.before = (call) => (call.method === 'PUT' && drops-- > 0 ? { drop: true } : initial(call));
    const { runtime } = open(access(mode));
    assert.equal((await runtime.execute('replace', replacement)).outcome, 'unknown');
    assert.equal((await runtime.execute('retry')).outcome, 'unknown');
    assert.equal(service.writes.length, 1);
    assert.equal((await runtime.execute('reconcile')).outcome, 'unknown');
    t.mock.timers.tick(64_999);
    assert.equal((await runtime.execute('reconcile')).outcome, 'unknown');
    assert.equal((await runtime.execute('retry')).outcome, 'unknown');
    assert.equal(service.writes.length, 1);
    t.mock.timers.tick(1);
    assert.equal((await runtime.execute('reconcile')).outcome, 'not_applied');
    assert.equal((await runtime.execute('retry')).outcome, 'applied');
    assert.equal(service.writes.length, 2);
    assert.equal(service.stored.version, 8);
  });
}

test('source material, drafts, ambiguous requests and ordinary stages never get an update operation', async (t) => {
  const { open, access, service, target } = await fixture(t);
  const i = target.instruction;
  const assignments: Assignment[] = [
    ...(['material', 'schedule'] as const).map((from) => ({ ...target, instruction: { ...i, from } })),
    ...(['draft', 'read', 'unclear'] as const).map((action) => ({ ...target, instruction: { ...i, action } })),
    ...(['consult', 'verify', 'review'] as const).map((stage) => ({ ...target, stage })),
    { ...target, instruction: { ...i, change: ' ' } },
    { ...target, instruction: { ...i, page: undefined } },
  ];
  for (const assignment of assignments) {
    const { runtime, tool } = open(access('standard'), assignment);
    assert.equal(runtime.allowed, false);
    assert.equal(await tool.call({ action: 'replace', document: replacement, connection: alias }), undefined);
    assert.equal((await runtime.execute('replace', replacement)).outcome, 'rejected');
    assert.equal((await runtime.execute('inspect')).outcome, 'current');
  }
  assert.equal(service.writes.length, 0);
});

test('separate worker database handles coordinate one request and confirm its only update', async (t) => {
  const { open, service, access } = await fixture(t);
  const workers = [open(access('standard')), open(access('standard'))];
  const results = await Promise.all(workers.map(({ runtime }) => runtime.execute('replace', replacement)));
  assert.ok(results.some((result) => result.outcome === 'applied'));
  for (const { runtime } of workers) assert.equal((await runtime.execute('reconcile')).outcome, 'applied');
  assert.equal(service.writes.length, 1);
});

for (const mode of routes) {
  test(
    mode + ' a failed read after an accepted PUT is unknown until an independent read succeeds',
    async (t) => {
      for (const fault of [401, 503, 'drop'] as const) {
        const { service, open, access } = await fixture(t);
        const normal = service.before;
        service.before = (call) => {
          if (call.method === 'GET' && service.writes.length > 0)
            return fault === 'drop' ? { drop: true } : { status: fault };
          return normal(call);
        };
        const { runtime } = open(access(mode));
        assert.equal((await runtime.execute('replace', replacement)).outcome, 'unknown');
        assert.equal((await runtime.execute('reconcile')).outcome, 'unknown');
        assert.equal((await runtime.execute('retry')).outcome, 'unknown');
        assert.equal(service.stored.version, 8);
        service.before = normal;
        assert.equal((await runtime.execute('reconcile')).outcome, 'applied');
        assert.equal(service.writes.length, 1);
      }
    },
  );
}
