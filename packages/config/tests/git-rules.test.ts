import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { GitAccess } from '@sacty/contracts/config';
import type { FixedDefinition } from '@sacty/contracts/project';
import type { Input, Pinned } from '@sacty/contracts/task';
import { sourceWithdrawal } from '@sacty/domain/project';

import { createGitRules } from '../src/git-rules.js';
import { standardConfig } from '../src/load.js';

const registered = 'https://github.com/example/project-context.git';
const warehouse = 'https://github.com/example/warehouse.git';
const parent = 'https://github.com/example/parent.git';
const hosted = 'https://git.example.org/team/app.git';

/** What a task was accepted with. */
interface Accepted {
  /** The repository of the guidance, if the definition names another one. */
  repo?: string;
  /** Everything that the guidance was read from. */
  origins?: string[];
  /** The repository of the code. */
  code?: string;
  anonymous?: true;
}

/** Why the task may not go on under the access in force. */
function withdrawn(
  { anonymous, code, origins = [registered], repo }: Accepted,
  access: GitAccess | undefined,
  shared = false,
): string | undefined {
  const version = { url: registered, commit: 'a'.repeat(40), digest: 'b'.repeat(64) };
  const definition: FixedDefinition = {
    ...version,
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', path: '.', repo },
      base_environment: 'sacty-base',
      targets: code === undefined ? {} : { web: { repository: code } },
    },
  };
  const input: Input = {
    project: 'stock',
    target: code === undefined ? undefined : 'web',
    title: '在庫',
    request: '',
    mode: 'ask',
    context: 'stock',
    backend: 'local',
    lenses: [],
  };
  const pinned: Pinned = {
    definition,
    context_origins: origins,
    context_anonymous: anonymous,
    project: { source: 'notes', path: '', branch: '', checks: [], max_files: 0, max_lines: 0 },
    backend: { kind: 'docker', image: 'worker:1' },
    context: {},
    roles: {},
    timeout: 60,
  };
  const config = { ...standardConfig(), registrations: { stock: registered } };
  return sourceWithdrawal({ definition: version, input }, pinned, {
    config,
    git: createGitRules(access, shared),
  });
}

test('two spellings are one repository, but an unusable text never is', () => {
  const { sameRepository } = createGitRules(undefined, false);
  assert.equal(sameRepository(registered, 'git@github.com:Example/project-context'), true);
  assert.equal(sameRepository(registered, warehouse), false);
  assert.equal(sameRepository(hosted, 'https://git.example.org:8443/team/app.git'), false);
  assert.equal(sameRepository('/srv/app', '/srv/app'), false);
});

test('knowing that two hosts lead to one repository on GitHub permits nothing', () => {
  const second = 'ssh://git@ssh.github.com:443/example/project-context.git';
  const listed = createGitRules({ repositories: ['https://github.com/example/'] }, true);
  assert.equal(listed.onGitHub?.(second), listed.onGitHub?.(registered));
  assert.equal(listed.onGitHub?.(second), 'example/project-context');
  assert.equal(listed.permission(second, registered), 'denied');
  assert.equal(listed.sameRepository(second, registered), false);
  // Nor does an entry for the second host open the first one.
  const other = createGitRules({ repositories: ['ssh://git@ssh.github.com:443/example/'] }, true);
  assert.equal(other.permission(second), 'granted');
  assert.equal(other.permission(registered), 'denied');
  for (const text of [hosted, '', '/srv/app']) assert.equal(listed.onGitHub?.(text), undefined, text);
});

test('a later confirmation gives the answer of the connection', () => {
  const alone = createGitRules(undefined, false);
  assert.equal(alone.permission(registered, registered), 'granted');
  assert.equal(alone.permission(warehouse, registered), 'anonymous');
  assert.equal(alone.permission(hosted, registered), 'denied');

  const listed = createGitRules({ repositories: ['https://github.com/example/'] }, true);
  assert.equal(listed.permission(warehouse, registered), 'granted');
  assert.equal(listed.permission(hosted, registered), 'denied');
});

test('nothing follows from a missing registration or an unusable text', () => {
  const alone = createGitRules(undefined, false);
  for (const origin of [undefined, '', '/srv/app']) {
    assert.equal(alone.permission(warehouse, origin), 'denied', origin);
  }
  const listed = createGitRules({ repositories: [warehouse] }, false);
  assert.equal(listed.permission(warehouse), 'granted');
  for (const text of ['', '/srv/app', 'file:///srv/app', 'https://synthetic@github.com/example/warehouse']) {
    assert.equal(listed.permission(text, registered), 'denied', text);
  }
});

test('a shared installation permits nothing without a list', () => {
  const shared = createGitRules({ directories: ['/srv/rules'] }, true);
  assert.equal(shared.permission(registered, registered), 'denied');
});

test('what only a list has granted is not taken for public once the list is gone', () => {
  const credentials = { 'github.com': 'env:SYNTHETIC' };
  const listed: GitAccess = { credentials, repositories: ['https://github.com/example/'] };
  const cases: Record<string, Accepted> = {
    'guidance of another repository': { repo: parent, origins: [parent] },
    'a parent or a submodule': { origins: [registered, parent] },
    code: { code: warehouse },
  };
  for (const [name, accepted] of Object.entries(cases)) {
    assert.equal(withdrawn(accepted, listed), undefined, name);
    for (const access of [{ credentials }, undefined]) {
      assert.equal(withdrawn(accepted, access), 'forbidden', name);
    }
    // The same version goes on when the operator restores the list.
    assert.equal(withdrawn(accepted, structuredClone(listed)), undefined, name);
  }
  // Nothing but the registration was ever needed.
  assert.equal(withdrawn({ code: registered }, listed), undefined);
  assert.equal(withdrawn({ code: registered }, undefined), undefined);
});

test('guidance that was read without a login goes on until a list leaves it out', () => {
  const open: Accepted = { origins: [registered, parent], anonymous: true };
  assert.equal(withdrawn(open, undefined), undefined);
  assert.equal(withdrawn(open, { repositories: [registered, parent] }), undefined);
  assert.equal(withdrawn(open, { repositories: [registered] }), 'forbidden');
  assert.equal(withdrawn(open, { repositories: [parent] }), 'forbidden');
  assert.equal(withdrawn(open, undefined, true), 'forbidden');
  assert.equal(withdrawn({ ...open, code: warehouse }, undefined), 'forbidden');
});

test('a local copy is the assigned one only while its repository leads to the same directory', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sacty-rules-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const [copy, link, other] = ['copy', 'link', 'other'].map((name) => join(base, name));
  await mkdir(copy);
  await mkdir(other);
  await symlink(copy, link);
  const assigns = (checkouts?: GitAccess['checkouts'], repository = warehouse): boolean =>
    createGitRules({ repositories: [warehouse], checkouts }, false).assignsCheckout(repository, copy);

  const alias = 'git@github.com:Example/warehouse';
  const cases: Record<string, [GitAccess['checkouts'], boolean]> = {
    'the same': [{ [warehouse]: copy }, true],
    'another spelling of the URL': [{ [alias]: copy }, true],
    'another path to the directory': [{ [warehouse]: link }, true],
    'more repositories': [{ [warehouse]: copy, [hosted]: other }, true],
    'another directory': [{ [warehouse]: other }, false],
    'only another repository': [{ [hosted]: copy }, false],
    'two entries': [{ [warehouse]: copy, [alias]: copy }, false],
    'no entry': [{}, false],
    'no list': [undefined, false],
  };
  for (const [name, [checkouts, expected]] of Object.entries(cases)) {
    assert.equal(assigns(checkouts), expected, name);
  }
  assert.equal(assigns({ [warehouse]: copy }, '/srv/app'), false);

  // The version is fixed already, so the directory itself may be gone.
  await rm(copy, { recursive: true });
  assert.equal(assigns({ [warehouse]: copy }), true);
  assert.equal(assigns({ [warehouse]: other }), false);
});

test('a directory is only permitted below a listed one', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'sacty-rules-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const real = join(base, 'real');
  await mkdir(real);
  await symlink(real, join(base, 'link'));

  const { permitsDirectory } = createGitRules({ directories: [join(base, 'link'), join(base, 'gone')] }, false);
  // What was read is recorded by its real path.
  assert.equal(permitsDirectory(join(real, 'team')), true);
  assert.equal(permitsDirectory(`${real}-other`), false);
  assert.equal(permitsDirectory(base), false);
  // The operator still lists it, and its content is already fixed.
  assert.equal(permitsDirectory(join(base, 'gone', 'team')), true);
  assert.equal(permitsDirectory('real'), false);
  assert.equal(createGitRules({}, false).permitsDirectory(real), false);
});
