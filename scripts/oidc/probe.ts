// Takes the place of Sacty behind the real proxy and records what arrives.
// check.sh starts it in the network namespace of the proxy.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
}

const origin = setting('SACTY_V2_PUBLIC_ORIGIN');
const issuer = setting('SACTY_OIDC_ISSUER');
const client = setting('SACTY_OIDC_CLIENT_ID');
const proof = await readFile(setting('SACTY_PROXY_TOKEN_FILE'), 'utf8');
const { host } = new URL(origin);

const received: IncomingMessage[] = [];
const upstream = createServer((incoming, response) => {
  received.push(incoming);
  response.end();
});

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} がありません`);
  return value;
}

function send(path: string, headers: OutgoingHttpHeaders = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const options = { host: '127.0.0.1', port: 4180, path, agent: false, headers: { Host: host, ...headers } };
    const outgoing = request(options, (response) => {
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers }));
      response.resume();
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}

async function waitForProxy(): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const reply = await send('/ping').catch(() => undefined);
    if (reply?.status === 200) return;
    if (Date.now() > deadline) throw new Error('認証プロキシが起動しません');
    await delay(100);
  }
}

/** Even the correct proof must not help someone who has not logged in. */
async function checkApi(): Promise<void> {
  const claimed = { 'X-Sacty-Subject': 'forged', 'X-Sacty-Proxy-Token': proof };
  for (const headers of [{}, claimed, { ...claimed, Cookie: '__Host-sacty_login=forged' }]) {
    assert.equal((await send('/api/tasks', headers)).status, 401);
  }
  assert.equal(received.length, 0, 'ログイン前の要求が Sacty に届きました');
}

async function checkLogin(): Promise<void> {
  const { status, headers } = await send('/');
  assert.equal(status, 302);
  const target = new URL(headers.location ?? '');
  assert.equal(target.origin + target.pathname, `${issuer}/auth`);
  const query = target.searchParams;
  assert.equal(query.get('response_type'), 'code');
  assert.equal(query.get('client_id'), client);
  assert.equal(query.get('redirect_uri'), `${origin}/oauth2/callback`);
  assert.equal(query.get('scope'), 'openid profile');
  assert.equal(query.get('code_challenge_method'), 'S256');
  for (const name of ['state', 'nonce', 'code_challenge']) {
    assert.ok(query.get(name), `${name} がありません`);
  }

  const cookies = headers['set-cookie'] ?? [];
  assert.ok(cookies.length > 0, 'ログインの開始を記録する Cookie がありません');
  for (const cookie of cookies) {
    assert.match(cookie, /^__Host-/);
    assert.match(cookie, /; *Secure/i);
    assert.match(cookie, /; *HttpOnly/i);
    assert.doesNotMatch(cookie, /; *Domain=/i);
  }
  assert.equal(received.length, 0, 'ログイン前の要求が Sacty に届きました');
}

async function checkHeaders(): Promise<void> {
  const { status } = await send('/oidc-check', {
    'X-Sacty-Subject': ['forged-1', 'forged-2'],
    'x-sacty-name': 'forged',
    'X-Sacty-Proxy-Token': 'forged',
    Cookie: '__Host-sacty_login=forged; other=forged',
    Authorization: 'Bearer forged',
  });
  assert.equal(status, 200);
  assert.equal(received.length, 1);
  const headers: NodeJS.Dict<string[]> = received[0]?.headersDistinct ?? {};
  assert.equal(headers['x-sacty-subject'], undefined, '外部から書いた利用者が届きました');
  assert.equal(headers['x-sacty-name'], undefined, '外部から書いた表示名が届きました');
  assert.deepEqual(headers['x-sacty-proxy-token'], [proof], '証明が共有ファイルの値だけになっていません');
  assert.equal(headers['cookie'], undefined, 'Cookie が届きました');
  // Sacty refuses this itself. Removing it would hide the mixed credentials.
  assert.deepEqual(headers['authorization'], ['Bearer forged']);
  assert.deepEqual(headers['host'], [host]);
}

upstream.listen(8080, '127.0.0.1');
await once(upstream, 'listening');
try {
  await waitForProxy();
  await checkApi();
  await checkLogin();
  await checkHeaders();
  console.log('Proxy: login required, forged headers and cookies removed, proof added OK');
} finally {
  upstream.close();
  upstream.closeAllConnections();
}
