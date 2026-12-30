import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { loadPages } from '../../src/http/pages.js';
import { localHeaders, loginHeaders, oidc, start, token, webRoot } from './support.js';

test('only regular files of the console can be selected', async (t) => {
  const outside = await webRoot(t, { 'private.js': 'outside' });
  const root = await webRoot(t, {
    'brand.svg': '<svg/>',
    '_next/static/app.js': 'run()',
    '.hidden.js': 'hidden',
    '.state/app.js': 'hidden',
    'server.pem': 'synthetic',
    'notes.md': 'notes',
  });
  await symlink(path.join(outside, 'private.js'), path.join(root, 'link.js'));
  await symlink(outside, path.join(root, 'directory'));
  assert.deepEqual([...loadPages(root).keys()].sort(), ['/_next/static/app.js', '/brand.svg', '/index.html']);
});

test('a directory without the console is refused at the start', async (t) => {
  const root = await webRoot(t);
  await mkdir(path.join(root, 'empty'));
  for (const name of ['empty', 'missing', 'index.html']) {
    assert.throws(() => loadPages(path.join(root, name)), /SACTY_V2_WEB_ROOT/);
  }
});

test('the console loads before a token is entered, and never contains one', async (t) => {
  const files = { 'app.css': 'p{}', 'app.js': 'run()', 'brand.svg': '<svg/>', '_next/[a]~1.js': 'part()' };
  const send = await start(t, { webRoot: await webRoot(t, files) });
  for (const [target, type, body] of [
    ['/', 'text/html; charset=utf-8', '<p>console</p>'],
    ['/?task=abc', 'text/html; charset=utf-8', '<p>console</p>'],
    ['/app.css', 'text/css; charset=utf-8', 'p{}'],
    ['/app.js', 'text/javascript; charset=utf-8', 'run()'],
    ['/brand.svg', 'image/svg+xml', '<svg/>'],
    ['/_next/[a]~1.js', 'text/javascript; charset=utf-8', 'part()'],
    ['/_next/%5Ba%5D~1.js', 'text/javascript; charset=utf-8', 'part()'],
  ]) {
    const reply = await send({ line: `GET ${target}` });
    assert.deepEqual([reply.status, reply.headers['content-type'], reply.body], [200, type, body], target);
    assert.equal(reply.body.includes(token), false);
  }
  const head = await send({ line: 'HEAD /app.js' });
  assert.deepEqual([head.status, head.headers['content-length'], head.body], [200, '5', '']);
});

test('every response carries the protection of the browser', async (t) => {
  const send = await start(t);
  for (const line of ['GET /', 'GET /missing.js', 'GET /api/tasks', 'POST /']) {
    const { headers } = await send({ line });
    const policy = String(headers['content-security-policy']);
    assert.match(policy, /default-src 'none'; script-src 'self'; style-src 'self'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|\*/);
    assert.equal(headers['cache-control'], 'no-store');
    assert.equal(headers['referrer-policy'], 'no-referrer');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['x-frame-options'], 'DENY');
    assert.equal(headers['access-control-allow-origin'], undefined);
  }
});

test('other paths and methods find nothing', async (t) => {
  const send = await start(t, { webRoot: await webRoot(t, { 'app.js': 'run()' }) });
  for (const target of [
    '/missing.js',
    '//app.js',
    '/./app.js',
    '/../app.js',
    '/%2e%2e/package.json',
    '/..%2fpackage.json',
    '/app.js/',
    '/app.js%00',
    '/%ff',
    '/%',
    '/_next',
  ]) {
    assert.equal((await send({ line: `GET ${target}` })).status, 404, target);
  }
  assert.equal((await send({ line: 'POST /app.js' })).status, 401);
  const refused = await send({ line: 'POST /app.js', headers: localHeaders });
  assert.deepEqual([refused.status, refused.headers.allow], [405, 'GET, HEAD']);
});

test('another host never receives the console', async (t) => {
  const send = await start(t);
  assert.equal((await send({ line: 'GET /', headers: { Host: 'other.test' } })).status, 403);
  assert.equal((await send({ line: 'GET /', headers: { Origin: 'https://other.test' } })).status, 403);
});

test('a link on another site opens the console of a shared token, but not the API', async (t) => {
  const send = await start(t, { settings: { mode: 'service', origin: 'https://factory.test', token } });
  const headers = {
    Host: 'factory.test',
    'Sec-Fetch-Site': 'cross-site',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
  };
  const opened = await send({ line: 'GET /?task=abc', headers });
  assert.deepEqual([opened.status, opened.body], [200, '<p>console</p>']);
  const authenticated = { ...headers, 'X-Kouba-Token': token };
  for (const line of ['GET /api/tasks', 'POST /api/tasks', 'POST /']) {
    assert.equal((await send({ line, headers: authenticated })).status, 403, line);
  }
});

test('behind the login, the console itself needs the login', async (t) => {
  const send = await start(t, { settings: oidc });
  assert.equal((await send({ line: 'GET /', headers: loginHeaders('subject-1') })).status, 200);
  assert.equal((await send({ line: 'GET /', headers: { Host: 'factory.test' } })).status, 403);
});
