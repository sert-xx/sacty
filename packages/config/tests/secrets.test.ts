import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  checkUrl,
  SecretError,
  systemSecret,
  systemSubscription,
  validateAuth,
  validRef,
  validSubscription,
} from '../src/secrets.js';
import type { AuthFields } from '../src/secrets.js';

const login = JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'synthetic' } });

const originalEnv = new Map<string, string | undefined>();

function assignEnv(name: string, value: string | undefined): void {
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
}

/** Keeps the first value, so that a test can set a variable repeatedly. */
function setEnv(name: string, value: string | undefined): void {
  if (!originalEnv.has(name)) originalEnv.set(name, process.env[name]);
  assignEnv(name, value);
}

afterEach(() => {
  for (const [name, value] of originalEnv) assignEnv(name, value);
  originalEnv.clear();
});

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function put(name: string, text: string, mode = 0o600): Promise<string> {
  await mkdir(dirname(name), { recursive: true });
  await writeFile(name, text, { mode });
  return name;
}

/** Replaces a command on the search path. HOME collects its arguments. */
async function fakeCommand(t: TestContext, name: string, body: string): Promise<string> {
  const dir = await tempDir(t);
  await put(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "$@" >"$HOME/args"\n${body}\n`, 0o700);
  setEnv('PATH', dir);
  setEnv('HOME', dir);
  return join(dir, 'args');
}

function rejectsSecret(result: Promise<string>): Promise<void> {
  return assert.rejects(result, (error: unknown) => {
    assert.ok(error instanceof SecretError);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.message, /synthetic/);
    return true;
  });
}

test('references name a source and never contain a value', () => {
  for (const ref of ['model-key', 'env:SYNTHETIC_KEY', 'op://Vault/Item/field']) {
    assert.ok(validRef(ref), ref);
  }
  for (const ref of [
    '',
    '-w',
    'two words',
    'env:',
    'env:1KEY',
    'env:KEY=value',
    'op://Vault/Item',
    'op://Vault/Item/a\nb',
    'op://Vault/Item/\u202efield',
    `op://Vault/Item/${'x'.repeat(512)}`,
  ]) {
    assert.ok(!validRef(ref), ref);
  }
});

test('an environment variable supplies a single line', async () => {
  setEnv('SACTY_SYNTHETIC', 'synthetic');
  assert.equal(await systemSecret('env:SACTY_SYNTHETIC'), 'synthetic');
  const large = 'x'.repeat(64 * 1024 + 1);
  for (const value of [undefined, '', '  ', 'synthetic\n', 'synthetic\r', large]) {
    setEnv('SACTY_SYNTHETIC', value);
    await rejectsSecret(systemSecret('env:SACTY_SYNTHETIC'));
  }
  await rejectsSecret(systemSecret('env:SACTY SYNTHETIC'));
});

test('a plain name is read from the keychain without unrelated variables', async (t) => {
  setEnv('OP_ACCOUNT', 'account');
  const args = await fakeCommand(t, 'security', `[ -z "$OP_ACCOUNT" ] || exit 3\nprintf 'synthetic\\n'`);
  assert.equal(await systemSecret('model-key'), 'synthetic');
  assert.equal(await readFile(args, 'utf8'), 'find-generic-password\n-s\nsacty\n-a\nmodel-key\n-w\n');
});

test('a 1Password reference selects the account from the environment', async (t) => {
  setEnv('OP_ACCOUNT', 'account');
  const args = await fakeCommand(t, 'op', `[ "$OP_ACCOUNT" = account ] || exit 3\nprintf synthetic`);
  assert.equal(await systemSecret('op://Vault/Item/field'), 'synthetic');
  assert.equal(await readFile(args, 'utf8'), 'read\n--no-newline\nop://Vault/Item/field\n');
});

test('a failed command exposes neither its output nor its cause', async (t) => {
  await fakeCommand(t, 'security', 'printf synthetic\nprintf synthetic >&2\nexit 1');
  await rejectsSecret(systemSecret('model-key'));
  // The search path only contains the command above.
  await rejectsSecret(systemSecret('op://Vault/Item/field'));
});

test('a command must return one line of text', async (t) => {
  await fakeCommand(t, 'security', "printf 'synthetic\\nsynthetic\\n'");
  await rejectsSecret(systemSecret('model-key'));
  await fakeCommand(t, 'security', "printf '\\377'");
  await rejectsSecret(systemSecret('model-key'));
});

test('a login is read from the given file or the default one', async (t) => {
  const dir = await tempDir(t);
  assert.equal(await systemSubscription(await put(join(dir, 'login.json'), login)), login);
  setEnv('HOME', dir);
  await rejectsSecret(systemSubscription(''));
  await put(join(dir, '.codex', 'auth.json'), login);
  assert.equal(await systemSubscription(''), login);
});

test('a login must be an ordinary file outside protected directories', async (t) => {
  const dir = await tempDir(t);
  const file = await put(join(dir, 'auth.json'), login);
  await symlink(file, join(dir, 'symbolic.json'));
  await rejectsSecret(systemSubscription(join(dir, 'symbolic.json')));
  await mkdir(join(dir, 'directory.json'));
  await rejectsSecret(systemSubscription(join(dir, 'directory.json')));
  await rejectsSecret(systemSubscription(join(dir, 'missing.json')));
  await rejectsSecret(systemSubscription(await put(join(dir, 'login.txt'), login)));

  await put(join(dir, '.ssh', 'login.json'), login);
  await rejectsSecret(systemSubscription(join(dir, '.ssh', 'login.json')));
  await symlink(join(dir, '.ssh'), join(dir, 'alias'));
  await rejectsSecret(systemSubscription(join(dir, 'alias', 'login.json')));

  const large = login + ' '.repeat(256 * 1024);
  await rejectsSecret(systemSubscription(await put(join(dir, 'large.json'), large)));

  assert.equal(await systemSubscription(file), login);
  await link(file, join(dir, 'hard.json'));
  await rejectsSecret(systemSubscription(file));
});

test('only a ChatGPT login is a subscription', () => {
  const tokens = { access_token: 'synthetic' };
  for (const value of [{ tokens }, { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens }]) {
    assert.ok(validSubscription(JSON.stringify(value)));
  }
  for (const value of [
    null,
    [],
    {},
    { tokens: null },
    { tokens: { access_token: '' } },
    { tokens: { access_token: 1 } },
    { auth_mode: 'apikey', tokens },
    { OPENAI_API_KEY: 'synthetic', tokens },
  ]) {
    assert.ok(!validSubscription(JSON.stringify(value)), JSON.stringify(value));
  }
  assert.ok(!validSubscription('{'));
});

test('a connection uses HTTPS unless it stays on this host', () => {
  for (const url of [
    'https://gateway.example/v1',
    'https://gateway.example:8443',
    'http://localhost:8080/v1',
    'http://127.0.0.1:8080',
    'http://[::1]:8080/v1',
  ]) {
    assert.ok(checkUrl(url), url);
  }
  for (const url of [
    '',
    'gateway.example',
    'ftp://gateway.example',
    'http://gateway.example',
    'http://127.0.0.1.example',
    'http://127.1',
    'http://localhost@gateway.example',
    'https://user:synthetic@gateway.example',
    'https://@gateway.example',
    'https://gateway.example/v1?key=synthetic',
    'https://gateway.example/v1?',
    'https://gateway.example/v1#part',
    'https://gateway.example/v1/../admin',
    'https://gateway.example/%2e%2e/admin',
    'https://gateway.example/%',
    'https://gateway.example\\v1',
    'https://gateway.example/v1\n',
    'https://gateway.example:99999',
  ]) {
    assert.ok(!checkUrl(url), url);
  }
});

test('every provider and mode accepts its own fields', () => {
  const secret = 'model-key';
  const bedrock = { mode: 'bedrock', secret, region: 'us-east-1' };
  const gateway = { mode: 'openai-compatible', secret, base_url: 'https://gateway.example/v1' };
  const valid: [string, AuthFields][] = [
    ['claude', { mode: 'subscription', secret }],
    ['claude', { mode: 'api-key', secret: 'op://Vault/Item/field' }],
    ['claude', { ...bedrock, secret: 'env:SYNTHETIC_KEY' }],
    ['codex', { mode: 'subscription' }],
    ['codex', { mode: 'subscription', auth_file: '~/.codex/auth.json' }],
    ['codex', { mode: 'subscription', auth_file: '/home/test/.sacty/login.json' }],
    ['codex', { mode: 'api-key', secret }],
    ['codex', bedrock],
    ['codex', { ...bedrock, endpoint: 'runtime' }],
    ['codex', { ...bedrock, endpoint: 'mantle', mantle_path: '/v1' }],
    ['codex', gateway],
    ['codex', { mode: 'runtime' }],
  ];
  for (const [provider, auth] of valid) {
    assert.doesNotThrow(() => validateAuth(provider, auth), JSON.stringify([provider, auth]));
  }
  const invalid: [string, AuthFields][] = [
    ['other', { mode: 'api-key', secret }],
    ['claude', { mode: 'subscription' }],
    ['claude', { mode: 'subscription', secret, auth_file: 'login.json' }],
    ['claude', { ...bedrock, endpoint: 'runtime' }],
    ['claude', gateway],
    ['codex', { mode: 'other', secret }],
    ['claude', { mode: 'runtime' }],
    ['codex', { mode: 'runtime', secret }],
    ['codex', { mode: 'runtime', auth_file: 'login.json' }],
    ['codex', { mode: 'runtime', base_url: 'https://gateway.example' }],
    ['codex', { mode: 'subscription', secret }],
    ['codex', { mode: 'subscription', auth_file: '/home/test/.env.local.json' }],
    ['codex', { mode: 'subscription', auth_file: '/home/test/.ssh/login.json' }],
    ['codex', { mode: 'api-key', secret: 'env:KEY=value' }],
    ['codex', { mode: 'api-key', secret, region: 'us-east-1' }],
    ['codex', { mode: 'api-key', secret, base_url: 'https://gateway.example' }],
    ['codex', { ...bedrock, region: 'us-east-1@other' }],
    ['codex', { ...bedrock, endpoint: 'other' }],
    ['codex', { ...bedrock, mantle_path: '/v1' }],
    ['codex', { ...bedrock, endpoint: 'mantle', mantle_path: '/v2' }],
    ['codex', { ...gateway, base_url: 'http://gateway.example' }],
  ];
  for (const [provider, auth] of invalid) {
    assert.throws(() => validateAuth(provider, auth), JSON.stringify([provider, auth]));
  }
});
