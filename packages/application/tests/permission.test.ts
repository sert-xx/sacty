import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Auth, Backend, Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Pinned, PinnedProject, Task } from '@sacty/contracts/task';

import { describeFailure } from '../src/errors.js';
import { evidence } from '../src/evidence.js';
import { confirmPermission, revoked } from '../src/permission.js';
import type { Settings } from '../src/ports.js';
import { openTasks, type NewTask } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from './support.js';

const auth: Auth = { mode: 'api-key', secret: 'synthetic-ref' };
const lead: Agent = { provider: 'claude', model: 'synthetic-model' };
const backend: Backend = { kind: 'docker', image: 'worker' };
const project: PinnedProject = {
  path: '/synthetic',
  branch: 'main',
  checks: [['node', '--test']],
  max_files: 0,
  max_lines: 0,
};
const fixed: Pinned = {
  ...pinnedSettings(60),
  project,
  backend,
  roles: { respond: { agent: lead, auth }, decide: { agent: lead, auth } },
};

/** The settings that the task was accepted under, after an optional change. */
function configured(change: (config: Config) => void = () => {}): Config {
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency: 2,
      max_reworks: 2,
    },
    projects: { stock: project },
    contexts: { base: {} },
    providers: { claude: { auth } },
    agents: { lead },
    backends: { local: backend },
  };
  change(config);
  return config;
}

/** Reads the task and its fixed settings back, as every caller does. */
async function accept(changes: Partial<NewTask> = {}): Promise<{ task: Task; pinned: Pinned }> {
  const tasks = openTasks(memoryStore());
  const { task } = await tasks.create(
    { key: 'key', input_hash: 'hash' },
    newTask({ pin_digest: digest(fixed), settings_revision: 1, ...changes }),
    { event: { kind: 'created', detail: '' }, objects: [evidence('pin', fixed)] },
  );
  return { task, pinned: await tasks.pinned(task) };
}

function provide(config: Config, revision: number): { settings: () => Promise<Settings> } {
  return { settings: async () => ({ config, revision }) };
}

test('an accepted task continues with the settings in force', async () => {
  const { task, pinned } = await accept();
  const config = configured((next) => {
    next.defaults.concurrency = 5;
    next.backends = { ...next.backends, spare: { kind: 'docker', image: 'another' } };
  });
  assert.deepEqual(await confirmPermission(provide(config, 2), task, pinned), { config, revision: 2 });
});

test('a withdrawn permission stops the task without revealing the settings', async () => {
  const withdrawals: Record<string, (config: Config) => void> = {
    project: (config) => {
      config.projects = {};
    },
    branch: (config) => {
      config.projects = { stock: { ...project, branch: 'release' } };
    },
    'read scope': (config) => {
      config.projects = { stock: { ...project, source_paths: ['docs'] } };
    },
    'write scope': (config) => {
      config.projects = { stock: { ...project, allowed_paths: ['docs'] } };
    },
    check: (config) => {
      config.projects = { stock: { ...project, checks: [['node', 'other']] } };
    },
    context: (config) => {
      config.contexts = {};
    },
    backend: (config) => {
      config.backends = { local: { ...backend, image: 'another' } };
    },
    agent: (config) => {
      config.agents = {};
    },
    connection: (config) => {
      config.providers = { claude: { auth: { ...auth, secret: 'other-ref' } } };
    },
  };
  const { task, pinned } = await accept();
  for (const [name, change] of Object.entries(withdrawals)) {
    await assert.rejects(
      confirmPermission(provide(configured(change), 2), task, pinned),
      (error) => {
        assert.deepEqual(describeFailure(error), { kind: 'invalid', message: revoked.message }, name);
        return true;
      },
      name,
    );
  }
});

test('every call reads the settings again', async () => {
  const { task, pinned } = await accept();
  let current: Settings = { config: configured(), revision: 1 };
  const deps = { settings: async () => current };
  assert.equal(await confirmPermission(deps, task, pinned), current);

  current = { config: configured((config) => (config.contexts = {})), revision: 2 };
  await assert.rejects(confirmPermission(deps, task, pinned), { code: 'scope' });
});

test('settings without revisions do not vouch for a task from another source', async () => {
  const settings = provide(configured(), 0);
  const followed = await accept();
  await assert.rejects(confirmPermission(settings, followed.task, followed.pinned), { code: 'scope' });

  const { task, pinned } = await accept({ settings_revision: 0 });
  assert.equal((await confirmPermission(settings, task, pinned)).revision, 0);
});

test('unreadable settings are neither a permission nor a withdrawal', async () => {
  const { task, pinned } = await accept();
  const cause = Object.assign(new Error('connect ECONNREFUSED 192.0.2.1:5432'), { code: 'ECONNREFUSED' });
  const settings = async (): Promise<never> => {
    throw cause;
  };
  await assert.rejects(confirmPermission({ settings }, task, pinned), (error) => {
    const { kind, message } = describeFailure(error);
    assert.equal(kind, 'unavailable');
    assert.doesNotMatch(message, /192\.0\.2\.1/);
    return true;
  });
});

test('an interruption reaches the source of the settings and stays one', async () => {
  const { task, pinned } = await accept();
  const settings = async (signal?: AbortSignal): Promise<Settings> => {
    signal?.throwIfAborted();
    return { config: configured(), revision: 1 };
  };
  await assert.rejects(confirmPermission({ settings }, task, pinned, AbortSignal.abort()), {
    name: 'AbortError',
  });
});
