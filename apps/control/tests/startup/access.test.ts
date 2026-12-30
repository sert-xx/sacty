import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { type AccessOptions, resolveAccess } from '../../src/startup/access.js';

const origin = 'https://factory.test';
const secrets: Record<string, string> = {
  'env:ACCESS': 'synthetic-access-token-for-tests',
  'env:ADMIN': 'synthetic-admin-token-for-tests',
  'env:SHORT': 'short',
};
const secret = async (ref: string): Promise<string> => secrets[ref] ?? assert.fail(ref);
const local: AccessOptions = { listen: '127.0.0.1:4780', origin: '', tokenRef: '', adminRef: '' };
const service: AccessOptions = { ...local, listen: '0.0.0.0:8080', origin, tokenRef: 'env:ACCESS' };

async function proxyEnv(t: TestContext): Promise<NodeJS.ProcessEnv> {
  const directory = await mkdtemp(join(tmpdir(), 'sacty-access-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'proof');
  await writeFile(file, 'synthetic-proxy-proof-for-tests', { mode: 0o600 });
  return {
    SACTY_AUTH_MODE: 'oidc-proxy',
    SACTY_OIDC_ISSUER: 'https://issuer.test',
    SACTY_PROXY_TOKEN_FILE: file,
  };
}

/** What the gate needs to know about a request. */
function request(host: string, headers: Record<string, string>) {
  const socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' };
  return { method: 'GET', rawHeaders: ['Host', host, ...Object.entries(headers).flat()], socket };
}

test('the startup URL alone is enough to connect on this machine', async () => {
  const access = await resolveAccess(local, {}, secret);
  const url = new URL(access.url({ host: '127.0.0.1', port: 4999 }));
  assert.equal(url.origin + url.pathname, 'http://127.0.0.1:4999/');
  const token = /^#key=([0-9a-f]{64})$/.exec(url.hash)?.[1] ?? '';
  const creator = access.gate.authenticate(request(url.host, { Authorization: `Bearer ${token}` }));
  assert.equal(creator.source, 'local');
  assert.equal(access.url({ host: '::1', port: 1 }), `http://[::1]:1/#key=${token}`);

  const next = await resolveAccess(local, {}, secret);
  assert.notEqual(next.url({ host: '127.0.0.1', port: 4999 }), url.href);
});

test('a token of the operator is never part of the startup URL', async () => {
  const fixed = await resolveAccess({ ...local, tokenRef: 'env:ACCESS' }, {}, secret);
  assert.equal(fixed.url({ host: '127.0.0.1', port: 4780 }), 'http://127.0.0.1:4780/');
  const shared = await resolveAccess(service, {}, secret);
  assert.deepEqual([shared.mode, shared.url(shared.address)], ['service', `${origin}/`]);
});

test('with a login proxy, only this machine can connect and no token is made', async (t) => {
  const env = await proxyEnv(t);
  const options = { ...local, origin };
  const access = await resolveAccess(options, env, secret);
  assert.deepEqual([access.mode, access.url(access.address)], ['oidc-proxy', `${origin}/`]);
  assert.throws(() => access.gate.authenticate(request('factory.test', {})), /認証の入口/);

  for (const listen of ['0.0.0.0:8080', '[::]:8080', '192.0.2.1:8080', 'factory.test:8080']) {
    await assert.rejects(resolveAccess({ ...options, listen }, env, secret), /ループバック/, listen);
  }
  await assert.rejects(resolveAccess({ ...options, tokenRef: 'env:ACCESS' }, env, secret), /併用/);
  await assert.rejects(resolveAccess(local, env, secret), /HTTPS オリジン/);
});

test('an incomplete setup never continues in another mode', async () => {
  const cases: [Partial<AccessOptions>, NodeJS.ProcessEnv, RegExp][] = [
    [{ ...local, listen: '0.0.0.0:4780' }, {}, /ループバック/],
    [{ ...local, listen: '[::]:4780' }, {}, /ループバック/],
    [{ ...local, listen: ':4780' }, {}, /待ち受け先は/],
    [{ ...local, listen: '127.0.0.1' }, {}, /待ち受け先は/],
    [{ ...local, listen: '127.0.0.1:65536' }, {}, /待ち受け先は/],
    [{ ...local, tokenRef: 'env:SHORT' }, {}, /24文字以上/],
    [local, { SACTY_OIDC_ISSUER: 'https://issuer.test' }, /SACTY_AUTH_MODE/],
    [local, { SACTY_AUTH_MODE: 'oidc' }, /SACTY_AUTH_MODE/],
    [{ tokenRef: '' }, {}, /-token-ref/],
    [{ listen: '127.0.0.1:8080' }, {}, /0\.0\.0\.0/],
    [{ origin: 'http://factory.test' }, {}, /HTTPS オリジン/],
  ];
  for (const [change, env, expected] of cases) {
    const options = { ...service, ...change };
    await assert.rejects(resolveAccess(options, env, secret), expected, JSON.stringify([change, env]));
  }
});

test('the token for administration is optional and differs from the other one', async () => {
  assert.equal((await resolveAccess(local, {}, secret)).gate.manage, false);
  const both = { ...local, tokenRef: 'env:ACCESS', adminRef: 'env:ADMIN' };
  assert.equal((await resolveAccess(both, {}, secret)).gate.manage, true);
  for (const adminRef of ['env:ACCESS', 'env:SHORT']) {
    await assert.rejects(resolveAccess({ ...both, adminRef }, {}, secret), /通常と異なる/, adminRef);
  }
});
