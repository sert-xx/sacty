import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';

import { callApi, createVisible, systemGh } from '../../src/github/gh.js';
import { presentName } from '../../src/github/repository.js';
import { failsWith } from './support.js';

const originalEnv = new Map<string, string | undefined>();

/** Keeps the first value, so that a test can set a variable repeatedly. */
function setEnv(name: string, value: string): void {
  if (!originalEnv.has(name)) originalEnv.set(name, process.env[name]);
  process.env[name] = value;
}

afterEach(() => {
  for (const [name, value] of originalEnv) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  originalEnv.clear();
});

/** Replaces gh on the search path. HOME collects what the command received. */
async function fakeGh(t: TestContext, body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-gh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'gh'), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  setEnv('PATH', `${dir}:/usr/bin:/bin`);
  setEnv('HOME', dir);
  return dir;
}

test('the command is fixed to github.com and does not receive unrelated secrets', async (t) => {
  setEnv('SACTY_SYNTHETIC', 'synthetic');
  setEnv('GH_HOST', 'other.example');
  const dir = await fakeGh(
    t,
    `[ -z "$SACTY_SYNTHETIC" ] || exit 3
[ "$GH_HOST" = github.com ] && [ "$GH_PROMPT_DISABLED" = 1 ] || exit 4
printf '%s\\n' "$@" >"$HOME/args"
cat >"$HOME/input"
printf '{"sha":"created"}'`,
  );
  const reply = await callApi(systemGh, 'repos/sample/test/git/trees', undefined, { text: '日本語' });
  assert.deepEqual(reply, { sha: 'created' });
  assert.deepEqual((await readFile(join(dir, 'args'), 'utf8')).trim().split('\n'), [
    'api',
    '--hostname',
    'github.com',
    'repos/sample/test/git/trees',
    '--method',
    'POST',
    '--input',
    '-',
  ]);
  // The payload can be large or private, so it is not an argument.
  assert.equal(await readFile(join(dir, 'input'), 'utf8'), '{"text":"日本語"}');
});

test('a failure exposes neither the output nor the cause', async (t) => {
  await fakeGh(t, 'printf synthetic\nprintf synthetic >&2\nexit 1');
  await assert.rejects(systemGh(['api']), (error: unknown) => {
    assert.ok(failsWith('unavailable')(error));
    assert.doesNotMatch(String(error), /synthetic/);
    return true;
  });
});

test('a visible write is only refused if GitHub answers so', async (t) => {
  const create = (): Promise<void> => createVisible(systemGh, 'repos/sample/test/pulls', {}, undefined);
  const cases = [
    ['HTTP/2.0 403 Forbidden', 'refused'],
    ['HTTP/1.1 422 Unprocessable Entity', 'refused'],
    ['HTTP/2.0 408 Request Timeout', 'unavailable'],
    ['HTTP/2.0 502 Bad Gateway', 'unavailable'],
    ['synthetic HTTP/2.0 403 Forbidden', 'unavailable'],
    ['', 'unavailable'],
  ] as const;
  for (const [status, code] of cases) {
    // Without the headers the command succeeds, which fails the test.
    const requested = `printf '%s\\n' "$@" | grep -qx -- --include || exit 0`;
    await fakeGh(t, `${requested}\nprintf '${status}\\n\\r\\n{}'\nexit 1`);
    await assert.rejects(create(), failsWith(code), status);
  }
  await fakeGh(t, "printf 'HTTP/2.0 201 Created\\n\\r\\n{}'");
  await create();
});

test('a rejected mutation is told from one whose outcome is open', async (t) => {
  const failure = (...types: (string | undefined)[]): string =>
    JSON.stringify({ data: null, errors: types.map((type) => ({ type, message: 'synthetic' })) });
  const cases = [
    [failure('UNPROCESSABLE'), 'refused'],
    [failure('FORBIDDEN'), 'refused'],
    // GitHub reports a timeout or an internal error without a type.
    [failure(undefined), 'unavailable'],
    [failure('UNPROCESSABLE', undefined), 'unavailable'],
    [failure('OTHER'), 'unavailable'],
    [failure(), 'unavailable'],
    ['{}', 'unavailable'],
    ['{', 'unavailable'],
  ] as const;
  for (const [body, code] of cases) {
    await fakeGh(t, `printf 'HTTP/2.0 200 OK\\nX-Synthetic: value\\r\\n\\r\\n${body}'\nexit 1`);
    await assert.rejects(createVisible(systemGh, 'graphql', {}, undefined), failsWith(code), body);
  }
});

test('only an answer of GitHub proves that a name leads nowhere', async (t) => {
  const dir = await fakeGh(
    t,
    `printf '%s\\n' "$@" >"$HOME/args"
printf 'HTTP/2.0 200 OK\\nX-Synthetic: a/b\\r\\n\\r\\nExample/Renamed\\n'`,
  );
  assert.equal(await presentName(systemGh, 'example/former'), 'Example/Renamed');
  assert.deepEqual((await readFile(join(dir, 'args'), 'utf8')).trim().split('\n'), [
    'api',
    '--hostname',
    'github.com',
    'repos/example/former',
    '--include',
    '--jq',
    '.full_name',
  ]);

  await fakeGh(t, `printf 'HTTP/2.0 404 Not Found\\n\\r\\n{}'\nexit 1`);
  assert.equal(await presentName(systemGh, 'example/former'), undefined);

  for (const body of [
    `printf 'HTTP/2.0 403 Forbidden\\n\\r\\n{}'\nexit 1`,
    `printf 'HTTP/2.0 429 Too Many Requests\\n\\r\\n{}'\nexit 1`,
    `printf 'HTTP/2.0 502 Bad Gateway\\n\\r\\n{}'\nexit 1`,
    `printf '{"message":"Not Found"}'\nexit 1`,
    `printf 'HTTP/2.0 200 OK\\nX-Synthetic: a/b\\r\\n\\r\\n'`,
    'exit 0',
  ]) {
    await fakeGh(t, body);
    await assert.rejects(presentName(systemGh, 'example/former'), failsWith('unavailable'), body);
  }
});

test('a missing command and a canceled call are failures', async (t) => {
  const dir = await fakeGh(t, 'exit 0');
  await assert.rejects(systemGh(['api'], { signal: AbortSignal.abort() }), failsWith('unavailable'));
  await rm(join(dir, 'gh'));
  // Another gh may be installed next to the system commands.
  setEnv('PATH', dir);
  await assert.rejects(systemGh(['api']), failsWith('unavailable'));
});

test('an ambiguous reply is rejected', async () => {
  for (const reply of ['', '{', '{"sha":"1","sha":"2"}']) {
    await assert.rejects(
      callApi(async () => reply, 'repos/sample/test', undefined),
      failsWith('unavailable'),
    );
  }
});

test('an Enterprise request uses only its gh profile, not a token for another server', async (t) => {
  setEnv('GH_TOKEN', 'sample-cloud');
  setEnv('GITHUB_TOKEN', 'sample-cloud');
  setEnv('GH_ENTERPRISE_TOKEN', 'sample-other');
  await fakeGh(
    t,
    `[ "$GH_HOST" = code.example.org ] || exit 1
[ -z "$GH_TOKEN$GITHUB_TOKEN$GH_ENTERPRISE_TOKEN" ] || exit 2
printf '{}'`,
  );
  assert.deepEqual(await callApi(systemGh, { host: 'code.example.org', path: 'user' }, undefined), {});
});
