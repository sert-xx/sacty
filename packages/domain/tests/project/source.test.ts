import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AddedChecks, Config } from '@sacty/contracts/config';
import type { FixedDefinition } from '@sacty/contracts/project';
import type { Pinned, Task } from '@sacty/contracts/task';

import {
  allowed,
  currentGrant,
  currentProject,
  type GitRules,
  registeredUrl,
  settingsProject,
  sourceWithdrawal,
  withdrawal,
} from '../../src/project.js';
import { accepted } from './support.js';

const origin = 'https://git.example/team/context';
const shop = 'https://git.example/team/shop';
const shared = 'https://git.example/team/rules';

interface World {
  config: Config;
  task: Task;
  pinned: Pinned;
  /** What the operator does not permit any more. */
  denied: Set<string>;
  git: GitRules;
}

/** A task on the target "web" of a registered project, as it has to be fixed at intake. */
function registered(): World {
  const { config, task, pinned } = accepted();
  config.projects = {};
  config.contexts = {};
  config.registrations = { sample: origin };
  Object.assign(config.environments?.web ?? {}, { selectable_checks: [['node', '--test']] });

  const definition: FixedDefinition = {
    url: origin,
    commit: 'd'.repeat(40),
    digest: 'e'.repeat(64),
    definition: {
      name: '在庫管理',
      context: { format: 'sacty-v1', repo: shared, path: '.' },
      base_environment: 'sacty-base',
      targets: {
        web: { repository: shop, environments: ['web'], allowed_paths: ['src'], checks: [['node', '--test']] },
      },
    },
  };
  const { url, commit, digest } = definition;
  task.definition = { url, commit, digest };
  Object.assign(task.input, { target: 'web', context: 'sample' });
  pinned.definition = definition;
  delete pinned.project.environments;

  const denied = new Set<string>();
  const git: GitRules = {
    sameRepository: (a, b) => a.replace(/\.git$/, '') === b.replace(/\.git$/, ''),
    permission: (repository) => (denied.has(repository) ? 'denied' : 'granted'),
    permitsDirectory: (path) => !denied.has(path),
    assignsCheckout: (_repository, path) => !denied.has(path),
  };
  return { config, task, pinned, denied, git };
}

/** The same project, for a question that needs no code. */
function question(): World {
  const world = registered();
  const { task, pinned } = world;
  task.stage = 'respond';
  delete task.environment;
  delete task.input.environment;
  delete task.input.target;
  delete task.input.allowed_paths;
  delete pinned.environment;
  pinned.project = { source: 'notes', path: '', branch: '', checks: [], max_files: 0, max_lines: 0 };
  pinned.backend.image = 'worker:dev';
  return world;
}

const reason = ({ config, git, task, pinned }: World) => withdrawal(task, pinned, { config, git, revision: 0 });

test('a registered project goes on under its fixed definition', () => {
  for (const world of [registered(), question()]) {
    assert.equal(reason(world), undefined);
    // Another spelling of the URL is not another repository.
    world.config.registrations = { sample: `${origin}.git` };
    assert.equal(reason(world), undefined);
    assert.equal(allowed(world.task, world.pinned, { ...world, revision: 0 }), true);
  }
});

test('the reason names what has to be restored', () => {
  const cases: Record<string, [(world: World) => void, string]> = {
    removed: [({ config }) => (config.registrations = {}), 'unregistered'],
    replaced: [({ config }) => (config.registrations = { sample: shop }), 'moved'],
    faulty: [
      ({ config }) => (config.registration_faults = { sample: { code: 'ambiguous', message: '' } }),
      'unregistered',
    ],
    'a project of the settings instead': [
      ({ config, pinned }) => {
        config.registrations = {};
        config.projects = { sample: { ...pinned.project, pages: undefined } };
      },
      'unregistered',
    ],
    definition: [({ denied }) => denied.add(origin), 'forbidden'],
    guidance: [({ denied }) => denied.add(shared), 'forbidden'],
    'inherited guidance': [
      ({ denied, pinned }) => {
        pinned.context_origins = [origin, 'https://git.example/team/parent'];
        denied.add('https://git.example/team/parent');
      },
      'forbidden',
    ],
    directory: [
      ({ denied, pinned }) => {
        pinned.context_origins = ['/srv/rules'];
        denied.add('/srv/rules');
      },
      'forbidden',
    ],
    'another commit': [
      ({ task }) => (task.definition = { url: origin, commit: 'f', digest: 'e' }),
      'forbidden',
    ],
    'only one record': [({ task }) => delete task.definition, 'forbidden'],
    backend: [({ config }) => delete config.backends?.local, 'forbidden'],
    agent: [({ config }) => (config.agents = {}), 'forbidden'],
    'another context': [({ task }) => (task.input.context = 'base'), 'forbidden'],
  };
  for (const [name, [change, expected]] of Object.entries(cases)) {
    for (const world of [registered(), question()]) {
      change(world);
      assert.equal(reason(world), expected, name);
    }
  }
  const { config, task, pinned } = registered();
  assert.equal(withdrawal(task, pinned, { config, revision: 0 }), 'forbidden', 'without the rules');
});

test('a withdrawn target only stops the work on it', () => {
  const [work, answer] = [registered(), question()];
  for (const world of [work, answer]) world.denied.add(shop);
  assert.deepEqual([reason(work), reason(answer)], ['forbidden', undefined]);

  const unknown = registered();
  unknown.task.input.target = 'constructor';
  assert.equal(reason(unknown), 'forbidden');
});

test('work on a local copy stops with its assignment, but earlier results do not depend on it', () => {
  const world = registered();
  const { config, denied, git, task, pinned } = world;
  denied.add(pinned.project.path);
  assert.equal(reason(world), 'forbidden');
  assert.equal(currentProject(task, pinned, { config, git }), undefined);
  // The repository itself is still permitted.
  assert.equal(sourceWithdrawal(task, pinned, { config, git }), undefined);
  denied.clear();
  assert.equal(reason(world), undefined);
  assert.equal(currentProject(task, pinned, { config, git })?.path, pinned.project.path);

  // Neither code from GitHub nor a question without code has a local copy to lose.
  const remote = registered();
  Object.assign(remote.pinned.project, { source: 'github', path: '', github: 'example/shop' });
  for (const other of [remote, question()]) {
    assert.equal(reason({ ...other, git: { ...other.git, assignsCheckout: () => false } }), undefined);
  }
});

test('a command from Git runs only while the operator offers it', () => {
  const { config, git, task, pinned } = registered();
  const settings = { config, git };
  assert.deepEqual(currentGrant(task, pinned, settings)?.project.checks, [['node', '--test'], ['lint']]);
  // Before an environment offers them, the definition contributes none.
  assert.deepEqual(currentProject(task, pinned, settings)?.checks, []);

  const web = config.environments?.web;
  assert.ok(web);
  web.selectable_checks = [['node', '--test', '--watch']];
  assert.equal(currentGrant(task, pinned, settings), undefined);
  web.selectable_checks = [['node', '--test'], ['types']];
  assert.equal(allowed(task, pinned, { ...settings, revision: 0 }), true);

  // Fixed settings that hold another command are no permission for it.
  pinned.project.checks = [['node', '--test'], ['lint'], ['curl', 'https://git.example']];
  assert.equal(allowed(task, pinned, { ...settings, revision: 0 }), false);
});

test('an added check only reaches the target that it was meant for', () => {
  const fixed = [['node', '--test'], ['lint']];
  const extra = ['integration'];
  const add = (config: Config, changes: Partial<AddedChecks> = {}, name = 'sample', target = 'web'): void => {
    const added: AddedChecks = { url: origin, repository: shop, checks: [['lint'], extra], ...changes };
    config.git_access = { added_checks: { [name]: { [target]: added } } };
  };
  const world = registered();
  const { config, git, task, pinned } = world;
  const offered = () => currentGrant(task, pinned, { config, git })?.project.checks;

  // It comes last, and what the task runs anyway is not repeated.
  add(config, { url: `${origin}.git` });
  assert.deepEqual(offered(), [...fixed, extra]);
  for (const [changes, name, target] of [
    [{}, 'other', 'web'],
    [{}, 'sample', 'api'],
    [{ url: shared }, 'sample', 'web'],
    [{ repository: shared }, 'sample', 'web'],
  ] as const) {
    add(config, changes, name, target);
    assert.deepEqual(offered(), fixed, JSON.stringify([changes, name, target]));
    // A task that has not taken it over depends on none of this.
    assert.equal(reason(world), undefined);
  }

  // After a recheck, the task needs it like any other check.
  pinned.project.checks = [...fixed, extra];
  assert.equal(reason(world), 'forbidden');
  add(config);
  assert.equal(reason(world), undefined);
  add(config, { checks: [['other']] });
  assert.equal(reason(world), 'forbidden');

  // It never stands in for a check that the environment has to offer.
  pinned.project.checks = fixed;
  add(config, { checks: fixed });
  Object.assign(config.environments?.web ?? {}, { selectable_checks: [] });
  assert.equal(reason(world), 'forbidden');

  // A project of the settings file has its own list.
  const own = accepted();
  add(own.config);
  assert.deepEqual(currentGrant(own.task, own.pinned, { config: own.config, git })?.project.checks, fixed);
});

test('a target needs an environment that its definition selects', () => {
  const world = registered();
  const { config, git, task, pinned } = world;
  const target = pinned.definition?.definition.targets.web;
  assert.ok(target);
  target.environments = ['other'];
  assert.equal(currentGrant(task, pinned, { config, git }), undefined);
  // Without a selection, every registered one is possible.
  delete target.environments;
  assert.ok(currentGrant(task, pinned, { config, git }));

  delete pinned.environment;
  delete task.environment;
  delete task.input.environment;
  assert.equal(currentGrant(task, pinned, { config, git }), undefined);
  assert.ok(currentGrant({ ...task, stage: 'respond' }, pinned, { config, git }));
});

test('a question stays bound to the base environment of its project', () => {
  const world = question();
  const { config, pinned } = world;
  assert.ok(pinned.definition);
  config.environments = { ...config.environments, 'sacty-base': { image: 'base:stable' } };
  assert.equal(reason(world), 'forbidden');
  pinned.backend.image = 'base:stable';
  assert.equal(reason(world), undefined);

  pinned.definition.definition.base_environment = 'docs';
  assert.equal(reason(world), 'forbidden');
  config.environments.docs = { image: 'base:stable' };
  assert.equal(reason(world), undefined);
});

test('the choice of an environment stays bound to the base environment as well', () => {
  const world = registered();
  const { config, task, pinned } = world;
  assert.ok(task.environment && pinned.definition);
  task.stage = 'choose';
  task.environment.image = 'base:stable';
  pinned.backend.image = 'base:stable';
  pinned.definition.definition.base_environment = 'docs';
  assert.equal(reason(world), 'forbidden');
  config.environments = { ...config.environments, docs: { image: 'base:stable' } };
  assert.equal(reason(world), undefined);
  config.environments.docs.image = 'base:next';
  assert.equal(reason(world), 'forbidden');
});

test('without a registered base environment, a choice stays bound to the image of the backend', () => {
  const world = registered();
  const { config, task, pinned } = world;
  const local = config.backends?.local;
  assert.ok(task.environment && local);
  task.stage = 'choose';
  task.environment.image = 'worker:dev';
  pinned.backend.image = 'worker:dev';
  assert.equal(reason(world), undefined);
  local.image = 'worker:next';
  assert.equal(reason(world), 'forbidden');
  local.image = 'worker:dev';
  assert.equal(reason(world), undefined);

  // Once the operator registers the name, that image counts instead.
  config.environments = { ...config.environments, 'sacty-base': { image: 'base:stable' } };
  assert.equal(reason(world), 'forbidden');
});

test('a name that stands for two projects stands for none', () => {
  const { config, task, pinned } = accepted();
  assert.equal(sourceWithdrawal(task, pinned, { config }), undefined);
  assert.ok(settingsProject(config, 'sample'));
  for (const change of [
    { registrations: { sample: origin } },
    { registration_faults: { sample: { code: 'invalid', message: '' } as const } },
  ]) {
    const both = { ...config, ...change };
    assert.equal(settingsProject(both, 'sample'), undefined);
    assert.equal(registeredUrl(both, 'sample'), undefined);
    assert.equal(sourceWithdrawal(task, pinned, { config: both }), 'revoked');
  }
  assert.equal(settingsProject(config, 'constructor'), undefined);
  assert.equal(registeredUrl({ projects: {}, registrations: {} }, 'constructor'), undefined);
});

test('recorded origins of an earlier project also need the permission', () => {
  const { config, task, pinned } = accepted();
  const { denied, git } = registered();
  pinned.context_origins = ['/srv/rules', shared];
  assert.equal(sourceWithdrawal(task, pinned, { config, git }), undefined);
  assert.equal(sourceWithdrawal(task, pinned, { config }), 'revoked');
  denied.add(shared);
  assert.equal(sourceWithdrawal(task, pinned, { config, git }), 'revoked');
});

test('guidance that the operator replaced needs no permission, but what was read instead does', () => {
  for (const world of [registered(), question()]) {
    const { denied, pinned } = world;
    // The definition still names the shared repository, which nobody has read.
    pinned.context_origins = ['/srv/rules'];
    denied.add(shared);
    assert.equal(reason(world), undefined);
    denied.add('/srv/rules');
    assert.equal(reason(world), 'forbidden');
    denied.delete('/srv/rules');
    assert.equal(reason(world), undefined);

    // Without a record of what was read, the definition is all that tells.
    pinned.context_origins = [];
    assert.equal(reason(world), 'forbidden');
  }
});

/** Takes away the list of the operator, so that only the registration itself still grants anything. */
function unlist(world: World): World {
  const permission: GitRules['permission'] = (repository) => (repository === origin ? 'granted' : 'anonymous');
  return { ...world, git: { ...world.git, permission } };
}

test('without a list, guidance only stays usable if nobody had to grant it', () => {
  const parent = 'https://git.example/team/parent';
  for (const used of [shared, parent]) {
    const world = question();
    const { denied, pinned } = world;
    assert.ok(pinned.definition);
    if (used === parent) {
      delete pinned.definition.definition.context.repo;
      pinned.context_origins = [origin, parent];
    }
    assert.equal(reason(world), undefined, used);
    assert.equal(reason(unlist(world)), 'forbidden', used);

    pinned.context_anonymous = true;
    assert.equal(reason(unlist(world)), undefined, used);
    // A list that grants the same repository changes nothing, and any other one withdraws it.
    assert.equal(reason(world), undefined, used);
    denied.add(used);
    assert.equal(reason(world), 'forbidden', used);
  }
});

test('code always has to be granted, however the guidance was read', () => {
  const world = registered();
  const { pinned } = world;
  pinned.context_anonymous = true;
  assert.equal(reason(world), undefined);
  assert.equal(reason(unlist(world)), 'forbidden');

  // Code next to the definition needs nothing but the registration.
  const target = pinned.definition?.definition.targets.web;
  assert.ok(target);
  target.repository = origin;
  assert.equal(reason(unlist(world)), undefined);
});
