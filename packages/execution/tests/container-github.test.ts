import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Backend as BackendConfig } from '@sacty/contracts/config';
import { digest, newId } from '@sacty/contracts/digest';
import type { Source, Spec } from '@sacty/contracts/job';
import { diffFor } from '@sacty/system/worktree';

import { openPublisher } from '../src/backend.js';
import { another, lab, noSecrets, outcomes, verification } from './container-support.js';

// scripts/test-docker-github.sh prepares an image that holds a repository in
// place of GitHub, and starts the manager with a synthetic login. Afterwards it
// checks how often the login was read and that no container or volume is left.
const image = process.env.SACTY_TEST_GITHUB_IMAGE ?? '';
const socket = process.env.SACTY_TEST_GITHUB_SOCKET ?? '';
const commit = process.env.SACTY_TEST_GITHUB_COMMIT ?? '';
const prepared = {
  skip: image === '' ? 'run scripts/test-docker-github.sh, which prepares the image and the manager' : false,
  timeout: 180_000,
};

const github = 'test/example';
const manager: BackendConfig = { kind: 'manager', workspace: 'task', image, socket };

// The login is put together here, so that this program does not find itself. The
// file that it writes proves that the search works.
const findLogin = `
login="synthetic-login""-not-valid"
ls -A /auth
touch /auth/written 2>/dev/null && echo written
printf %s "$login" >/tmp/control
grep -rlsF "$login" /tmp /proc/[0-9]*/environ || :`;

test('a manager lends the login to fetch and to publish, but never to a worker', prepared, async (t) => {
  const setting = lab(t, manager, { remote: true, stage: 'implement', ttl_seconds: 300 });
  const { backend, spec, until, finished } = setting;
  await backend.ensure(spec);
  const { instance } = await until(spec, 'ready');
  const observed: Spec = { ...spec, instance };

  assert.ok(backend.load);
  const source: Source = { commit, github, paths: ['src', 'test'], files: null };
  const manifest = await backend.load(observed, source);
  assert.deepEqual(Object.keys(manifest.entries).sort(), ['src/stock.mjs', 'test/stock.test.mjs']);
  assert.deepEqual(await backend.load(observed, source), manifest);

  const base = digest(manifest);
  const request = verification(observed, [], {
    stage: 'implement',
    timeout_seconds: 60,
    workspace: { digest: base },
    agent: { provider: 'claude', model: 'haiku' },
    credential: { mode: 'api-key', value: 'synthetic-api-key-not-valid' },
    input: { title: '在庫の表示', request: '', criteria: ['在庫不足のとき0を返す'] },
  });
  await backend.submit(observed, request);
  const { problem, changes = {}, originals = {} } = await finished(observed);
  assert.equal(problem, undefined);
  // Only the container has the source, so the patch depends on what it returned.
  const { patch, paths } = await diffFor(originals, changes);
  assert.deepEqual(paths, ['src/stock.mjs']);

  const check = another(observed);
  const checks = [
    ['node', '--test'],
    ['sh', '-c', findLogin],
  ];
  const workspace = { digest: base, delta: changes };
  await backend.submit(check, verification(check, [], { workspace, checks }));
  const [tests, search] = outcomes(await finished(check));
  assert.equal(tests?.[0], 0, tests?.[1]);
  assert.deepEqual(search, [0, 'sealed\n/tmp/control']);

  const id = newId();
  const publication = {
    id,
    github,
    branch: 'main',
    base: commit,
    issue: 1,
    title: 'fix: 在庫不足の表示',
    message: `fix: 在庫不足の表示\n\nSacty-Task: ${id}`,
    patch,
    body: '確認済みの本文',
  };
  const head = await openPublisher(manager, noSecrets)(publication, t.signal);
  assert.notEqual(head, commit);
});
