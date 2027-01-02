import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import type { JiraSite, JiraSubscription } from '@sacty/contracts/automation';
import { createJira } from '../src/jira.js';
import { client, prose } from '../src/jira/wire.js';

interface Reply {
  data?: unknown;
  status?: number;
  location?: string;
}
async function wire(t: TestContext, edition: JiraSite['edition']) {
  const replies: Reply[] = [];
  const requests: { body?: Record<string, unknown>; method?: string; path?: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    let content = '';
    req.setEncoding('utf8');
    req.on('data', (v: string) => {
      content += v;
    });
    req.on('end', () => {
      requests.push({
        path: req.url,
        auth: req.headers.authorization,
        method: req.method,
        body: content ? (JSON.parse(content) as Record<string, unknown>) : undefined,
      });
      const { data, status, location } = replies.shift() ?? { status: 500 };
      res.writeHead(status ?? 200, { 'content-type': 'application/json', ...(location ? { location } : {}) });
      res.end(JSON.stringify(data ?? {}));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/tickets';
  const cloud = edition === 'cloud';
  const site: JiraSite = {
    url,
    edition,
    projects: ['tools'],
    token: 'env:DEMO',
    spaces: ['SHOP'],
    acceptance: 'customfield_123',
    ...(cloud ? { email: 'demo@example.test' } : {}),
  };
  const jira = createJira(async (ref) => {
    assert.equal(ref, site.token);
    return 'example-token';
  });
  return { site, replies, requests, jira };
}
test('different Jira clients on one site share the limit, a queued comment is cancellable', async (t) => {
  const { site, replies, requests } = await wire(t, 'cloud');
  const token = async () => 'example-token';
  const read = client(site, token);
  const now = performance.now();
  t.mock.method(performance, 'now', () => now);
  for (let i = 0; i < 10; i++) {
    replies.push({ status: 200 });
    await read('/myself');
  }
  const cancel = new AbortController();
  const comment = client({ ...site, url: site.url + '/other' }, token, cancel.signal);
  const queued = comment('/issue/1/comment', { body: 'do not send' });
  await new Promise<void>((done) => setImmediate(done));
  cancel.abort();
  await assert.rejects(queued, { name: 'AbortError' });
  assert.equal(requests.length, 10);
});

const rule: JiraSubscription = {
  kind: 'jira',
  site: 'tickets',
  project: 'tools',
  space: 'SHOP',
  label: 'to-review',
  query: 'status = Open OR priority = High',
  actors: ['team'],
};
function item(id: string, key: string, actor = 'team') {
  return {
    id,
    key,
    fields: {
      summary: 'Title ' + key,
      reporter: { accountId: actor, key: actor, name: 'different' },
      updated: '2026-12-10T01:03:04Z',
      labels: ['to-review'],
    },
  };
}
for (const edition of ['cloud', 'data-center'] as const) {
  const cloud = edition === 'cloud';
  const root = '/tickets/rest/api/' + (cloud ? '3' : '2');
  test(edition + ' search fences JQL, reads two pages and filters the reporter', async (t) => {
    const { site, replies, requests, jira } = await wire(t, edition);
    replies.push(
      {
        data: {
          issues: [item('105', 'SHOP-5')],
          ...(cloud ? { nextPageToken: 'next' } : { startAt: 0, total: 2 }),
        },
      },
      {
        data: {
          issues: [item('107', 'SHOP-7', 'other')],
          ...(cloud ? { isLast: true } : { startAt: 1, total: 2 }),
        },
      },
    );
    const hits = await jira.search(site, rule);
    assert.deepEqual(
      hits.map((m) => [m.id, m.eligible]),
      [
        ['105', true],
        ['107', false],
      ],
    );
    assert.equal(requests[0].path, root + (cloud ? '/search/jql' : '/search'));
    assert.equal(requests[0].method, 'POST');
    assert.equal(
      requests[1].body?.jql,
      'project = "SHOP" AND labels = "to-review" AND (status = Open OR priority = High) ORDER BY updated ASC, key ASC',
    );
    assert.equal(requests[1].body?.[cloud ? 'nextPageToken' : 'startAt'], cloud ? 'next' : 1);
    assert.ok(
      requests.every(
        (r) =>
          r.auth ===
          (cloud
            ? 'Basic ' + Buffer.from('demo@example.test:example-token').toString('base64')
            : 'Bearer example-token'),
      ),
    );
    replies.push({ data: { issues: [item('108', 'ELSE-1')], total: 1, startAt: 0 } });
    await assert.rejects(jira.search(site, rule), /プロジェクト/);
  });
  test(edition + ' import preserves evidence and comment lookup requires the connected author', async (t) => {
    const { site, replies, requests, jira } = await wire(t, edition);
    const adf = (text: string) =>
      cloud
        ? { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
        : text;
    const ticket = item('105', 'SHOP-5');
    const who = { accountId: 'ops', key: 'ops' };
    const result = 'SHOP-5 completed\n[Sacty result 55]';
    const first = { body: adf('remember paged comments'), author: who, id: '401' };
    const pages = [
      { data: { startAt: 0, total: 2, comments: [first] } },
      { data: { startAt: 1, total: 2, comments: [{ ...first, id: '402', body: adf('second') }] } },
    ];
    replies.push(
      {
        data: {
          ...ticket,
          fields: {
            ...ticket.fields,
            description: adf('do this'),
            customfield_123: adf('works'),
            parent: item('102', 'SHOP-2'),
            issuelinks: [{ inwardIssue: item('101', 'HIDE-1') }, { outwardIssue: item('103', 'SHOP-3') }],
          },
        },
      },
      ...pages,
    );
    const imported = await jira.read(site, 'SHOP-5');
    assert.deepEqual(imported.criteria, ['works']);
    assert.match(imported.request, /do this.*works.*SHOP-2.*SHOP-3.*401.*remember paged.*402.*second/s);
    assert.doesNotMatch(imported.request, /HIDE/);
    assert.ok(requests[0].path?.startsWith(root + '/issue/SHOP-5?fields='));
    assert.ok(requests[2].path?.includes('/issue/105/comment?startAt=1'));
    replies.push({ data: who }, { data: { id: '405' } });
    const author = await jira.actor(site);
    await jira.post(site, '105', result);
    const body = requests[4].body?.body;
    assert.equal(requests[4].path, root + '/issue/105/comment');
    assert.equal(typeof body, cloud ? 'object' : 'string');
    assert.equal(prose(body), result);
    const spoof = { id: '404', body, author: { key: 'guest', accountId: 'guest' } };
    replies.push(
      { data: { startAt: 0, total: 1, comments: [spoof] } },
      { data: { startAt: 0, total: 2, comments: [spoof, { id: '405', body, author: who }] } },
    );
    assert.equal(await jira.find(site, '105', result, author), undefined);
    assert.equal(await jira.find(site, '105', result, author), '405');
    replies.push({ data: item('106', 'SHOP-6') });
    await assert.rejects(jira.read(site, '105'), /応答/);
  });
}
test('never follow redirects or expose upstream bodies or secret resolver failures', async (t) => {
  const { site, replies, requests, jira } = await wire(t, 'cloud');
  replies.push(
    { status: 302, location: site.url + '/other' },
    { status: 403, data: { error: 'private response' } },
    { status: 429 },
  );
  await assert.rejects(jira.actor(site), /接続/);
  assert.equal(requests.length, 1);
  await assert.rejects(
    jira.post(site, '1', 'ok'),
    (e) => e instanceof Error && e.message.includes('403') && !e.message.includes('private'),
  );
  await assert.rejects(jira.actor(site), /利用上限/);
  await assert.rejects(
    createJira(async () => {
      throw new Error('SENSITIVE');
    }).actor(site),
    (e) => e instanceof Error && !e.message.includes('SENSITIVE'),
  );
  await assert.rejects(jira.read(site, '../myself'));
  assert.equal(requests.length, 3);
});

test('a dedicated Jira proxy receives the configured path, without direct authorization', async (t) => {
  const { site, replies, requests } = await wire(t, 'data-center');
  const proxy = new URL(site.url).origin;
  const routed = { ...site, url: 'https://example.org/tickets', proxy, token: undefined };
  replies.push({ data: { id: '324' } });
  const jira = createJira(async () => {
    throw new Error('unexpected credential lookup');
  });
  await jira.post(routed, '98', 'Confirm stock');
  assert.deepEqual(requests, [
    {
      method: 'POST',
      path: '/tickets/rest/api/2/issue/98/comment',
      auth: undefined,
      body: { body: 'Confirm stock' },
    },
  ]);
});
