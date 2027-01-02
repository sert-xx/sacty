import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import type { ServiceCommand } from '@sacty/contracts/services';
import { createWiki } from '../src/pages/wiki.js';

async function example(t: TestContext) {
  const requests: { method: string; path: string; authorization?: string; data?: unknown }[] = [];
  const replies: unknown[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (part: string) => {
      body += part;
    });
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        authorization: req.headers.authorization,
        data: body ? JSON.parse(body) : undefined,
      });
      const next = replies.shift();
      if (next === null) {
        res.destroy();
        return;
      }
      res.writeHead(next === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(next ?? {}));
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
  const site = {
    url: 'https://sample.atlassian.net',
    proxy: 'http://127.0.0.1:' + address.port,
    projects: ['stock'],
    link_write: true,
  };
  const wiki = createWiki(async () => {
    throw new Error('proxy must handle credentials');
  });
  return { site, wiki, requests, replies };
}
const command: ServiceCommand = {
  action: 'create_child',
  target: '42',
  title: 'Summary',
  before: '',
  text: 'One & two\n<example>',
  service: 'wiki',
  instruction: '作成',
};
const page = {
  id: '42',
  title: 'Parent',
  status: 'current',
  spaceId: '7',
  version: { number: 3 },
  body: { storage: { value: '<p>original</p>' } },
};
const value = '<p>One &amp; two</p><p>&lt;example&gt;</p>';
test('create a child of the linked page and read it back, with no client credential on the proxy', async (t) => {
  const { site, wiki, requests, replies } = await example(t);
  replies.push(
    page,
    { id: '51' },
    {
      ...page,
      id: '51',
      title: command.title,
      parentId: '42',
      version: { number: 1 },
      body: { storage: { value } },
    },
  );
  assert.equal(await wiki.apply(site, command, '3'), site.url + '/wiki/pages/viewpage.action?pageId=51');
  assert.deepEqual(
    requests.map((r) => r.method),
    ['GET', 'POST', 'GET'],
  );
  assert.ok(requests.every((r) => !r.authorization));
  assert.deepEqual(requests[1].data, {
    title: 'Summary',
    status: 'current',
    body: { representation: 'storage', value },
    parentId: '42',
    spaceId: '7',
  });
});
test('edit a unique paragraph without interpreting the supplied HTML and preserve unrelated content', async (t) => {
  const { site, wiki, requests, replies } = await example(t);
  replies.push(
    page,
    undefined,
    { id: '42' },
    { ...page, version: { number: 4 }, body: { storage: { value } } },
  );
  await wiki.apply(site, { ...command, title: '', action: 'replace_text', before: 'original' }, '3');
  assert.equal(requests[2].method, 'PUT');
  assert.deepEqual(requests[2].data, {
    id: '42',
    title: 'Parent',
    status: 'current',
    version: { number: 4 },
    body: { representation: 'storage', value },
  });
});
test('do not replace a changed page, send twice after disconnect, or claim a different parent', async (t) => {
  const { site, wiki, requests, replies } = await example(t);
  replies.push(page);
  await assert.rejects(wiki.apply(site, command, '2'), { code: 'changed' });
  replies.push(page, null);
  await assert.rejects(wiki.apply(site, command, '3'), { code: 'unknown' });
  assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  replies.push(
    page,
    { id: '51' },
    {
      ...page,
      id: '51',
      title: command.title,
      parentId: '99',
      version: { number: 1 },
      body: { storage: { value } },
    },
  );
  await assert.rejects(wiki.apply(site, command, '3'), { code: 'unknown' });
});
