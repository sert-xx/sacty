import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Backend } from '@sacty/contracts/config';
import { ProcessError } from '@sacty/system/process';

import { resolveImage } from '../../src/environment.js';

const hash = 'a'.repeat(64);
const pinned = `registry.example.com/team/app@sha256:${hash}`;
const docker: Backend = { kind: 'docker', image: 'worker:dev' };
const remotes = (['kubernetes', 'manager', 'http'] as const).map((kind): Backend => ({ kind, image: pinned }));

function setVariable(t: TestContext, name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

/** Records every call, to prove that nothing is pulled, tagged or built. */
async function fakeDocker(t: TestContext, body: string): Promise<() => Promise<string>> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = join(dir, 'calls');
  await writeFile(log, '');
  await writeFile(join(dir, 'docker'), `#!/bin/sh\necho "$*" >> "$HOME/calls"\n${body}\n`, { mode: 0o700 });
  setVariable(t, 'PATH', dir);
  setVariable(t, 'HOME', dir);
  return () => readFile(log, 'utf8');
}

test('a local tag is pinned to the ID of its content', async (t) => {
  setVariable(t, 'SACTY_TEST_SECRET', 'synthetic');
  const description = JSON.stringify({ Id: `sha256:${hash}`, Os: 'linux', Architecture: 'arm64', Size: 1 });
  const calls = await fakeDocker(t, `[ -z "$SACTY_TEST_SECRET" ] || exit 1\necho '${description}'`);
  const image = await resolveImage(docker, { image: 'worker:dev' });
  assert.deepEqual(image, { reference: 'worker:dev', id: `sha256:${hash}`, platform: 'linux/arm64' });
  assert.equal(await calls(), 'image inspect --format {{json .}} worker:dev\n');
});

test('an image that cannot be confirmed is an error and is never replaced', async (t) => {
  const missing = /指定イメージがありません.*代用しません.*再試行.*運用設定を直して/;
  const unavailable = /起動状態、権限を確認/;
  const invalid = /イメージ情報を確認できません/;
  const cases: [name: string, body: string, expected: RegExp][] = [
    ['image', "echo 'Error response from daemon: No such image: worker:dev' >&2; exit 1", missing],
    ['object', "echo 'Error: No such object: worker:dev' >&2; exit 1", missing],
    ['other image', "echo 'Error: No such image: worker:dev-other' >&2; exit 1", unavailable],
    ['daemon', "echo 'Cannot connect to the Docker daemon' >&2; exit 1", unavailable],
    ['denied', "echo 'permission denied: synthetic' >&2; exit 1", unavailable],
    ['malformed', 'echo malformed', invalid],
    ['empty', ':', invalid],
    ['short ID', `echo '{"Id":"sha256:abc","Os":"linux","Architecture":"arm64"}'`, invalid],
    ['no platform', `echo '{"Id":"sha256:${hash}","Os":"linux"}'`, invalid],
  ];
  for (const [name, body, expected] of cases) {
    await t.test(name, async (t) => {
      const calls = await fakeDocker(t, body);
      await assert.rejects(resolveImage(docker, { image: 'worker:dev' }), (error: unknown) => {
        assert.match(String(error), expected);
        assert.doesNotMatch(String(error), /synthetic/);
        return true;
      });
      assert.equal(await calls(), 'image inspect --format {{json .}} worker:dev\n');
    });
  }
});

test('a host without Docker is told what to check', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setVariable(t, 'PATH', dir);
  await assert.rejects(resolveImage(docker, { image: 'worker:dev' }), /Docker の導入/);
});

test('a time limit and a cancellation are told apart', async (t) => {
  const calls = await fakeDocker(t, 'while :; do :; done');
  const environment = { image: 'worker:dev' };
  await assert.rejects(
    resolveImage(docker, environment, AbortSignal.abort()),
    (error: unknown) => error instanceof ProcessError && error.reason === 'cancelled',
  );
  assert.equal(await calls(), '');
  await assert.rejects(resolveImage(docker, environment, AbortSignal.timeout(50)), /時間切れ/);
});

test('a remote backend gets the registry digest without asking the local Docker', async (t) => {
  const calls = await fakeDocker(t, 'exit 1');
  for (const backend of remotes) {
    const image = await resolveImage(backend, { image: pinned });
    assert.deepEqual(image, { reference: pinned, id: pinned });
    for (const mutable of ['team/app:latest', `sha256:${hash}`, `@sha256:${hash}`, `${pinned}0`]) {
      await assert.rejects(resolveImage(backend, { image: mutable }), /@sha256/);
    }
  }
  assert.equal(await calls(), '');
});
