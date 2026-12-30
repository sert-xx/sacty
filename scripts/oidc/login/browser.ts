// What the probes share: a browser without pages, and the provider as another
// application sees it. Node.js runs these files as they are, so an import names
// the .ts file. No message may contain a cookie, a token or the query of an address.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { OutgoingHttpHeaders } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

export interface Call {
  method?: string;
  headers?: OutgoingHttpHeaders | undefined;
  body?: string;
  port?: number | undefined;
}

export interface Reply {
  status: number;
  location: string;
  cookies: string[];
  body: string;
}

export interface Creator {
  id: string;
  name: string;
  source: string;
}

export interface Person {
  subject: string;
  /** What /api/me has to answer, with no other field. */
  creator: Creator;
}

export const origin = setting('SACTY_V2_PUBLIC_ORIGIN');
const issuer = setting('SACTY_OIDC_ISSUER');
export const me = new URL('/api/me', origin);

// The addresses are public ones. This replaces the HTTPS entry, which passes
// requests on to these ports and keeps the Host header.
const ports = new Map([
  [origin, 4180],
  [issuer, 5556],
]);
export const sactyPort = 8080;

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} がありません`);
  return value;
}

export function send(url: URL, call: Call = {}): Promise<Reply> {
  const { method = 'GET', headers = {}, body = '', port = ports.get(url.origin) } = call;
  if (port === undefined) throw new Error(`${url.origin} は試験の対象ではありません`);
  return new Promise((resolve, reject) => {
    const options = {
      host: '127.0.0.1',
      port,
      method,
      path: url.pathname + url.search,
      agent: false,
      headers: { Host: url.host, ...headers },
      signal: AbortSignal.timeout(10_000),
    };
    const outgoing = request(options, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
      });
      response.on('error', reject);
      response.on('end', () => {
        const { location = '', 'set-cookie': cookies = [] } = response.headers;
        resolve({ status: response.statusCode ?? 0, location, cookies, body: text });
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

async function waitFor(url: URL, port?: number): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const reply = await send(url, { port }).catch(() => undefined);
    if (reply !== undefined && reply.status < 500) return;
    if (Date.now() > deadline) throw new Error(`${url.origin}${url.pathname} が応答しません`);
    await delay(100);
  }
}

export async function waitForServices(): Promise<void> {
  await waitFor(new URL('/.well-known/openid-configuration', issuer));
  await waitFor(me, sactyPort);
  await waitFor(new URL('/ping', origin));
}

/** Cookies go back only to the address that set them. */
export class Browser {
  readonly #cookies = new Map<string, Map<string, string>>();

  async send(url: URL, call: Call = {}): Promise<Reply> {
    const jar = this.#cookies.get(url.origin) ?? new Map<string, string>();
    this.#cookies.set(url.origin, jar);
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const headers = cookie ? { ...call.headers, Cookie: cookie } : call.headers;
    const reply = await send(url, { ...call, headers });
    for (const line of reply.cookies) store(jar, line, url.origin === origin);
    return reply;
  }

  /** Follows redirects to a page, or to an address outside of this test. */
  async open(start: URL, connector: string): Promise<{ url: URL; status: number }> {
    let url = start;
    for (let step = 0; step < 12; step += 1) {
      if (!ports.has(url.origin)) return { url, status: 0 };
      if (url.origin === issuer && url.pathname === '/auth') {
        // Replaces the choice on the login page of the provider.
        url.searchParams.set('connector_id', connector);
      }
      const { status, location } = await this.send(url);
      if (status !== 302 && status !== 303) return { url, status };
      url = new URL(location, url);
    }
    throw new Error('ログインの転送が終わりません');
  }
}

function store(jar: Map<string, string>, line: string, fromProxy: boolean): void {
  const [pair = '', ...rest] = line.split(/; */);
  const separator = pair.indexOf('=');
  const name = pair.slice(0, separator);
  const attributes = new Map(
    rest.map((attribute) => {
      const [key = '', value = ''] = attribute.split('=');
      return [key.toLowerCase(), value];
    }),
  );
  if (fromProxy) {
    const safe =
      name.startsWith('__Host-') &&
      attributes.has('secure') &&
      attributes.has('httponly') &&
      !attributes.has('domain');
    assert.ok(safe, 'プロキシの Cookie が、HTTPS と同じホストに限られていません');
  }
  const expired =
    Number(attributes.get('max-age') ?? 1) <= 0 || Date.parse(attributes.get('expires') ?? '') <= Date.now();
  if (expired) jar.delete(name);
  else jar.set(name, pair.slice(separator + 1));
}

export function field(value: unknown, name: string): unknown {
  return new Map<string, unknown>(Object.entries(value ?? {})).get(name);
}

export function textField(value: unknown, name: string): string {
  const found = field(value, name);
  return typeof found === 'string' ? found : '';
}

/**
 * Asks the provider as another application, without the proxy. The connection to
 * it is a loopback, so the signature of the answer needs no check here.
 */
export async function askProvider(connector: string): Promise<Person> {
  const redirect = 'https://check.example.test/callback';
  const client = { client_id: 'subject-check', redirect_uri: redirect };
  const start = new URL('/auth', issuer);
  start.search = new URLSearchParams({
    ...client,
    response_type: 'code',
    scope: 'openid profile',
  }).toString();
  const { url, status } = await new Browser().open(start, connector);
  assert.equal(`${status} ${url.origin}${url.pathname}`, `0 ${redirect}`);

  const reply = await send(new URL('/token', issuer), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...client,
      client_secret: await readFile('/run/check/secret', 'utf8'),
      grant_type: 'authorization_code',
      code: url.searchParams.get('code') ?? '',
    }).toString(),
  });
  assert.equal(reply.status, 200, '発行元が ID トークンを返しません');
  const [, payload = ''] = textField(JSON.parse(reply.body), 'id_token').split('.');
  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
  const subject = textField(claims, 'sub');
  assert.ok(subject, '発行元の ID トークンに sub がありません');

  // The same calculation as in docs/oidc.md, independent of the code of Sacty.
  const id = createHash('sha256').update(JSON.stringify({ issuer, subject })).digest('hex');
  const name = textField(claims, 'preferred_username') || `利用者 ${id.slice(0, 8)}`;
  return { subject, creator: { id, name, source: 'oidc' } };
}

/** Pass the browser of someone who has logged out to change the person in it. */
export async function login(connector: string, browser = new Browser()): Promise<Browser> {
  assert.equal((await browser.send(me)).status, 401, 'ログイン前に利用できました');
  const { url, status } = await browser.open(new URL('/', origin), connector);
  assert.equal(`${status} ${url.origin}${url.pathname}`, `200 ${origin}/`);
  return browser;
}

export async function logout(browser: Browser): Promise<void> {
  await browser.send(new URL('/oauth2/sign_out', origin));
  assert.equal((await browser.send(me)).status, 401, 'ログアウト後に利用できました');
}
