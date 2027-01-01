import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { type AuthSettings, createGate, resolveAuth } from '../../src/identity.js';

const token = 'synthetic-access-token-for-tests';
const proof = 'synthetic-proxy-proof-for-tests';
const origin = 'https://factory.test';
const issuer = 'https://issuer.test/tenant';

async function proofFile(t: TestContext, text: string, mode = 0o600): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'proof');
  await writeFile(path, text);
  // Set explicitly, because the umask limits the mode of a new file.
  await chmod(path, mode);
  return path;
}

function proxyEnv(file: string): NodeJS.ProcessEnv {
  return {
    SACTY_AUTH_MODE: 'oidc-proxy',
    SACTY_OIDC_ISSUER: issuer,
    SACTY_PROXY_TOKEN_FILE: file,
  };
}

test('without a mode, the origin decides between local and service use', async () => {
  assert.equal((await resolveAuth({}, { token })).mode, 'local');
  assert.equal((await resolveAuth({}, { token, origin })).mode, 'service');
});

test('a proxy is set up from the environment and the shared file', async (t) => {
  const file = await proofFile(t, `${proof}\n`, 0o640);
  const link = `${file}-link`;
  await symlink(file, link);
  for (const path of [file, link]) {
    const settings = await resolveAuth(proxyEnv(path), { origin });
    assert.deepEqual(settings, { mode: 'oidc-proxy', origin, issuer, proof, admin: undefined });
    createGate(settings);
  }
});

test('an incomplete or mixed setup never becomes a weaker mode', async (t) => {
  const file = await proofFile(t, proof);
  await assert.rejects(resolveAuth({ SACTY_AUTH_MODE: 'oidc' }, { token }), /SACTY_AUTH_MODE/);
  await assert.rejects(resolveAuth({ SACTY_OIDC_ISSUER: issuer }, { token }), /SACTY_AUTH_MODE/);
  await assert.rejects(resolveAuth({ SACTY_PROXY_TOKEN_FILE: file }, { token }), /SACTY_AUTH_MODE/);
  await assert.rejects(resolveAuth(proxyEnv(file), { origin, token }), /併用/);
  const withoutOrigin = await resolveAuth(proxyEnv(file), {});
  assert.throws(() => createGate(withoutOrigin), /HTTPS オリジン/);
});

test('the shared file must be private, regular and small', async (t) => {
  const readable = await proofFile(t, proof, 0o644);
  const large = await proofFile(t, 'a'.repeat(4097));
  const missing = `${large}-missing`;
  for (const path of ['', 'proof', readable, large, missing, tmpdir()]) {
    await assert.rejects(resolveAuth(proxyEnv(path), { origin }), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /SACTY_PROXY_TOKEN_FILE/);
      assert.equal(error.message.includes(tmpdir()), false);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('a gate needs an exact public HTTPS origin', () => {
  for (const invalid of [
    '',
    'http://factory.test',
    'https://localhost',
    'https://127.0.0.1',
    'https://[::1]',
    'https://user@factory.test',
    'https://factory.test/',
    'https://factory.test?x',
    'https://factory.test#x',
    'https://factory.test:',
    'https://Factory.test',
    'https://*.test',
  ]) {
    const service: AuthSettings = { mode: 'service', origin: invalid, token };
    const oidc: AuthSettings = { mode: 'oidc-proxy', origin: invalid, issuer, proof };
    assert.throws(() => createGate(service), /HTTPS オリジン/, invalid);
    assert.throws(() => createGate(oidc), /HTTPS オリジン/, invalid);
  }
  createGate({ mode: 'service', origin: 'https://factory.test:8443', token });
});

test('a gate needs one HTTPS issuer', () => {
  for (const invalid of ['', 'http://issuer.test', 'http://localhost', 'https://issuer.test?x']) {
    const settings: AuthSettings = { mode: 'oidc-proxy', origin, issuer: invalid, proof };
    assert.throws(() => createGate(settings), /SACTY_OIDC_ISSUER/, invalid);
  }
});

test('a gate needs long and distinct secrets', () => {
  for (const invalid of ['', 'short', `${token}\n`, '秘'.repeat(24)]) {
    assert.throws(() => createGate({ mode: 'local', token: invalid }), /接続トークン/);
    assert.throws(() => createGate({ mode: 'oidc-proxy', origin, issuer, proof: invalid }), /プロキシの証明/);
    assert.throws(() => createGate({ mode: 'local', token, admin: invalid }), /管理用/);
  }
  assert.throws(() => createGate({ mode: 'local', token, admin: token }), /管理用/);
  assert.throws(() => createGate({ mode: 'oidc-proxy', origin, issuer, proof, admin: proof }), /管理用/);
});
