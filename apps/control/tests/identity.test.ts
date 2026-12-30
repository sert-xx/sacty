import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type OutgoingHttpHeaders, request as httpRequest } from 'node:http';
import { test } from 'node:test';

import { sha256 } from '@sacty/contracts/digest';

import { AccessError, type AuthSettings, createGate, type GateRequest } from '../src/identity.js';

const token = 'synthetic-access-token-for-tests';
const admin = 'synthetic-admin-token-for-tests';
const proof = 'synthetic-proxy-proof-for-tests';
const origin = 'https://factory.test';
const issuer = 'https://issuer.test/tenant';

const local: AuthSettings = { mode: 'local', token, admin };
const service: AuthSettings = { mode: 'service', origin, token, admin };
const oidc: AuthSettings = { mode: 'oidc-proxy', origin, issuer, proof, admin };

type Headers = Record<string, string | string[] | undefined>;

const localHeaders: Headers = { Host: '127.0.0.1:4780', Authorization: `Bearer ${token}` };
const serviceHeaders: Headers = { Host: 'factory.test', 'X-Kouba-Token': token };
const oidcHeaders: Headers = {
  Host: 'factory.test',
  'X-Sacty-Proxy-Token': proof,
  'X-Sacty-Subject': 'subject-1',
  'X-Sacty-Name': 'Person A',
};

interface Connection {
  method?: string;
  remoteAddress?: string;
  localAddress?: string;
}

function request(headers: Headers, connection: Connection = {}): GateRequest {
  const { method = 'GET', remoteAddress = '127.0.0.1', localAddress = '127.0.0.1' } = connection;
  const rawHeaders = Object.entries(headers).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().flatMap((item) => [name, item]),
  );
  return { method, rawHeaders, socket: { remoteAddress, localAddress } };
}

/** Header bytes as Node presents them. */
function wire(text: string): string {
  return Buffer.from(text).toString('latin1');
}

function status(action: () => unknown): number {
  try {
    action();
    return 200;
  } catch (error) {
    if (error instanceof AccessError) return error.status;
    throw error;
  }
}

function expectStatus(
  settings: AuthSettings,
  base: Headers,
  cases: readonly [Headers, number, Connection?][],
): void {
  const gate = createGate(settings);
  for (const [headers, want, connection] of cases) {
    const sent = request({ ...base, ...headers }, connection);
    const label = JSON.stringify([headers, connection]);
    assert.equal(
      status(() => gate.authenticate(sent)),
      want,
      label,
    );
  }
}

test('a local token gives a local creator without a login', () => {
  const creator = createGate(local).authenticate(request(localHeaders));
  assert.deepEqual(creator, { id: 'local', name: 'ローカル利用者', source: 'local' });
});

test('a shared token is not presented as a person', () => {
  const creator = createGate(service).authenticate(request(serviceHeaders));
  assert.deepEqual(creator, { id: 'shared-token', name: '共有トークン', source: 'service' });
});

test('local mode accepts one valid token on this machine only', () => {
  expectStatus(local, localHeaders, [
    [{ Origin: 'http://127.0.0.1:4780' }, 200],
    [{ Host: 'localhost:4780', Origin: 'http://localhost:4780' }, 200],
    [{ Host: '[::1]:4780' }, 200, { remoteAddress: '::1', localAddress: '::1' }],
    [{ Authorization: undefined }, 401],
    [{ Authorization: 'Bearer wrong' }, 401],
    [{ Authorization: [`Bearer ${token}`, `Bearer ${token}`] }, 401],
    [{ Authorization: undefined, 'X-Kouba-Token': token }, 401],
    [{ Host: undefined }, 403],
    [{ Host: ['127.0.0.1:4780', '127.0.0.1:4780'] }, 403],
    [{ Host: '127.0.0.1.other.test:4780' }, 403],
    [{ Host: 'user@127.0.0.1:4780' }, 403],
    [{ Host: 'other.test' }, 403],
    [{ Origin: 'null' }, 403],
    [{ Origin: 'http://127.0.0.1:4799' }, 403],
    [{ Origin: ['http://127.0.0.1:4780', 'http://127.0.0.1:4780'] }, 403],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403],
    [{}, 403, { remoteAddress: '192.0.2.1' }],
  ]);
});

test('service mode trusts the configured origin and not forwarded headers', () => {
  const remote: Connection = { remoteAddress: '192.0.2.1', localAddress: '192.0.2.2' };
  expectStatus(service, serviceHeaders, [
    [{ Origin: origin }, 200, remote],
    [{ Authorization: 'Bearer owned-by-the-entry' }, 200, remote],
    [{ 'X-Kouba-Token': undefined, Authorization: `Bearer ${token}` }, 401],
    [{ 'X-Kouba-Token': [token, token] }, 401],
    [{ Host: 'other.test', 'X-Forwarded-Host': 'factory.test' }, 403],
    [{ Host: '127.0.0.1' }, 403],
    [{ Origin: 'http://factory.test' }, 403],
    [{ Origin: 'null' }, 403],
  ]);
});

test('token modes refuse headers that claim a person', () => {
  for (const name of ['X-Sacty-Subject', 'X-Sacty-Name', 'X-Sacty-Proxy-Token']) {
    expectStatus(local, localHeaders, [[{ [name]: 'value' }, 403]]);
    expectStatus(service, serviceHeaders, [[{ [name]: 'value' }, 403]]);
  }
});

test('a proxy identifies a person without revealing the subject', () => {
  const creator = createGate(oidc).authenticate(request(oidcHeaders));
  assert.deepEqual(Object.keys(creator).sort(), ['id', 'name', 'source']);
  // Spelled out, because another derivation would disown every earlier task.
  const identity = '{"issuer":"https://issuer.test/tenant","subject":"subject-1"}';
  assert.equal(creator.id, sha256(identity));
  assert.equal(creator.name, 'Person A');
  assert.equal(creator.source, 'oidc');
});

test('issuer and subject identify a person, and the name does not', () => {
  const identify = (settings: AuthSettings, headers: Headers = {}) =>
    createGate(settings).authenticate(request({ ...oidcHeaders, ...headers }));
  const person = identify(oidc);
  const renamed = identify(oidc, { 'X-Sacty-Name': 'Person B' });
  assert.equal(renamed.id, person.id);
  assert.equal(renamed.name, 'Person B');
  const namesake = identify(oidc, { 'X-Sacty-Subject': 'subject-2' });
  const elsewhere = identify({ ...oidc, issuer: 'https://other-issuer.test/tenant' });
  assert.equal(new Set([person.id, namesake.id, elsewhere.id]).size, 3);
});

test('a name is optional and read as UTF-8', () => {
  const gate = createGate(oidc);
  const name = (value: string | undefined) =>
    gate.authenticate(request({ ...oidcHeaders, 'X-Sacty-Name': value })).name;
  assert.equal(name(wire('利用者 甲')), '利用者 甲');
  assert.match(name(undefined), /^利用者 [0-9a-f]{8}$/);
  assert.equal(name(''), name(undefined));
});

test('proxy mode rejects missing, repeated, invalid and mixed credentials', () => {
  expectStatus(oidc, oidcHeaders, [
    [{ 'X-Sacty-Proxy-Token': undefined }, 403],
    [{ 'X-Sacty-Proxy-Token': 'wrong' }, 403],
    [{ 'X-Sacty-Proxy-Token': [proof, proof] }, 403],
    [{ 'X-Sacty-Subject': undefined }, 401],
    [{ 'X-Sacty-Subject': '' }, 401],
    [{ 'X-Sacty-Subject': ['subject-1', 'subject-2'] }, 401],
    [{ 'X-Sacty-Subject': 'subject-1', 'x-sacty-subject': 'subject-2' }, 401],
    [{ 'X-Sacty-Subject': 'a'.repeat(255) }, 200],
    [{ 'X-Sacty-Subject': 'a'.repeat(256) }, 401],
    [{ 'X-Sacty-Subject': wire('甲') }, 401],
    [{ 'X-Sacty-Name': ['Person A', 'Person B'] }, 401],
    [{ 'X-Sacty-Name': '\xff' }, 401],
    [{ 'X-Sacty-Name': wire('A\u202eB') }, 401],
    [{ 'X-Sacty-Name': 'a'.repeat(201) }, 401],
    [{ 'X-Kouba-Token': token }, 401],
    [{ Authorization: `Bearer ${token}` }, 401],
  ]);
});

test('proxy mode never takes a person from other headers', () => {
  const claims = {
    'X-Forwarded-User': 'subject-1',
    'X-Forwarded-Email': 'person@example.test',
    'X-Auth-Request-User': 'subject-1',
    Cookie: 'subject=subject-1',
  };
  expectStatus(oidc, oidcHeaders, [
    [{ ...claims, 'X-Sacty-Subject': undefined }, 401],
    [{ ...claims, 'X-Sacty-Proxy-Token': undefined }, 403],
  ]);
});

test('proxy mode accepts connections from this machine only', () => {
  expectStatus(oidc, oidcHeaders, [
    [{}, 403, { remoteAddress: '192.0.2.1' }],
    [{}, 403, { localAddress: '192.0.2.2' }],
    [{}, 403, { remoteAddress: '' }],
    [{ Host: '127.0.0.1:4780' }, 403],
  ]);
});

test('a change through the proxy must name this site as its origin', () => {
  expectStatus(oidc, oidcHeaders, [
    [{ Origin: origin }, 200, { method: 'POST' }],
    [{}, 403, { method: 'POST' }],
    [{ Origin: 'null' }, 403, { method: 'POST' }],
    [{ Origin: 'https://sibling.factory.test' }, 403, { method: 'POST' }],
    [{ Origin: origin, 'Sec-Fetch-Site': 'cross-site' }, 403, { method: 'POST' }],
  ]);
});

test('token modes serve pages before a token is entered', () => {
  for (const [settings, Host] of [
    [local, '127.0.0.1:4780'],
    [service, 'factory.test'],
  ] as const) {
    const gate = createGate(settings);
    assert.equal(
      status(() => gate.page(request({ Host }))),
      200,
    );
    assert.equal(
      status(() => gate.page(request({ Host }, { method: 'POST' }))),
      401,
    );
    assert.equal(
      status(() => gate.page(request({ Host: 'other.test' }))),
      403,
    );
  }
});

test('token modes let another site open a page and nothing else', () => {
  const link: Headers = {
    'Sec-Fetch-Site': 'cross-site',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
  };
  for (const [settings, headers] of [
    [local, localHeaders],
    [service, serviceHeaders],
  ] as const) {
    const gate = createGate(settings);
    const { Host } = headers;
    const page = (extra: Headers, connection?: Connection) =>
      status(() => gate.page(request({ Host, ...link, ...extra }, connection)));
    assert.equal(page({}), 200);
    assert.equal(page({ Host: 'other.test' }), 403);
    assert.equal(page({ Origin: 'https://other.test' }), 403);
    assert.equal(page({ 'Sec-Fetch-Dest': 'iframe' }), 403);
    assert.equal(page({ 'Sec-Fetch-Dest': 'script', 'Sec-Fetch-Mode': 'no-cors' }), 403);
    assert.equal(page({ 'Sec-Fetch-Mode': undefined, 'Sec-Fetch-Dest': undefined }), 403);
    assert.equal(page(headers, { method: 'POST' }), 403);
    // Even valid tokens do not open the API to another site.
    const api = request({ ...headers, ...link, 'X-Kouba-Admin': admin });
    assert.equal(
      status(() => gate.authenticate(api)),
      403,
    );
    assert.equal(
      status(() => gate.authenticateAdmin(api)),
      403,
    );
  }
});

test('proxy mode requires a login for pages and accepts the return from it', () => {
  const gate = createGate(oidc);
  const page = (headers: Headers) => status(() => gate.page(request({ ...oidcHeaders, ...headers })));
  const returning: Headers = {
    'Sec-Fetch-Site': 'cross-site',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Dest': 'document',
  };
  assert.equal(page({}), 200);
  assert.equal(page({ 'X-Sacty-Subject': undefined }), 401);
  assert.equal(page({ 'X-Sacty-Proxy-Token': undefined }), 403);
  assert.equal(page(returning), 200);
  assert.equal(page({ ...returning, 'Sec-Fetch-Dest': 'iframe' }), 403);
  assert.equal(page({ ...returning, 'Sec-Fetch-Mode': 'no-cors' }), 403);
  // The exception is for pages. The API stays closed to other sites.
  const api = request({ ...oidcHeaders, ...returning });
  assert.equal(
    status(() => gate.authenticate(api)),
    403,
  );
});

test('administration needs the additional token as well as the caller', () => {
  for (const [settings, headers] of [
    [local, localHeaders],
    [service, serviceHeaders],
    [oidc, oidcHeaders],
  ] as const) {
    const gate = createGate(settings);
    const manage = (extra: Headers) => status(() => gate.authenticateAdmin(request({ ...headers, ...extra })));
    assert.equal(gate.manage, true);
    assert.equal(manage({ 'X-Kouba-Admin': admin }), 200);
    assert.equal(manage({}), 403);
    assert.equal(manage({ 'X-Kouba-Admin': `${admin}x` }), 403);
    assert.equal(manage({ 'X-Kouba-Admin': [admin, admin] }), 403);
    const { Host } = headers;
    const alone = request({ Host, 'X-Kouba-Admin': admin });
    assert.notEqual(
      status(() => gate.authenticateAdmin(alone)),
      200,
    );
  }
  const gate = createGate({ ...local, admin: undefined });
  assert.equal(gate.manage, false);
  const sent = request({ ...localHeaders, 'X-Kouba-Admin': '' });
  assert.equal(
    status(() => gate.authenticateAdmin(sent)),
    403,
  );
});

test('a rejection does not repeat what was received', () => {
  const gate = createGate(oidc);
  const sent = request({ ...oidcHeaders, 'X-Sacty-Subject': ['private-1', 'private-2'] });
  assert.throws(
    () => gate.authenticate(sent),
    (error: unknown) => error instanceof AccessError && !/private|synthetic/.test(error.message),
  );
});

test('the boundary holds on a real loopback connection', async (t) => {
  const gate = createGate(oidc);
  const server = createServer((incoming, response) => {
    try {
      response.end(JSON.stringify(gate.authenticate(incoming)));
    } catch (error) {
      response.statusCode = error instanceof AccessError ? error.status : 500;
      response.end();
    }
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const { port } = address;

  function send(headers: OutgoingHttpHeaders): Promise<{ code: number; body: string }> {
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        { host: '127.0.0.1', port, agent: false, headers: { Host: 'factory.test', ...headers } },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            body += chunk;
          });
          response.on('end', () => resolve({ code: response.statusCode ?? 0, body }));
        },
      );
      outgoing.on('error', reject);
      outgoing.end();
    });
  }

  const trusted = { 'X-Sacty-Proxy-Token': proof, 'X-Sacty-Subject': 'subject-1' };
  const accepted = await send({ ...trusted, 'X-Sacty-Name': wire('利用者 甲') });
  assert.equal(accepted.code, 200);
  assert.match(accepted.body, /"name":"利用者 甲"/);
  assert.equal((await send({ 'X-Sacty-Subject': 'subject-1' })).code, 403);
  const repeated = { ...trusted, 'X-Sacty-Subject': ['subject-1', 'subject-2'] };
  assert.equal((await send(repeated)).code, 401);
});
