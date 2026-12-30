import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Auth, Backend, Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Pinned, PinnedProject, Task } from '@sacty/contracts/task';
import type { GitRules, RepositoryPermission } from '@sacty/domain/project';

import { describeFailure } from '../src/errors.js';
import { evidence } from '../src/evidence.js';
import { confirmPermission, revoked, WithdrawnError } from '../src/permission.js';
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
  // One message stands for all of these causes, so it has to name every section behind them.
  for (const section of ['projects', 'contexts', 'backends', 'providers']) {
    assert.ok(revoked.message.includes(section), section);
  }
  assert.match(revoked.message, /新しい依頼を作成/);
});

test('a registered project tells who can restore its permission', async () => {
  const url = 'https://git.example/team/context';
  const web = 'https://git.example/team/web';
  const version = { url, commit: 'c'.repeat(40), digest: 'd'.repeat(64) };
  const { task: accepted, pinned: settled } = await accept({ settings_revision: 0 });
  const task: Task = {
    ...accepted,
    definition: version,
    input: { ...accepted.input, context: 'stock', target: 'web' },
  };
  const pinned: Pinned = {
    ...settled,
    // Nothing offers a check to a question, so none is fixed.
    project: { ...settled.project, checks: [] },
    definition: {
      ...version,
      definition: {
        name: '在庫管理',
        context: { format: 'sacty-v1', path: '.' },
        base_environment: 'sacty-base',
        targets: { web: { repository: web } },
      },
    },
  };
  const permissions = new Map<string, RepositoryPermission>([
    [url, 'granted'],
    [web, 'granted'],
  ]);
  const checkouts = new Map([[web, project.path]]);
  const git: GitRules = {
    sameRepository: (a, b) => a === b,
    permission: (repository) => permissions.get(repository) ?? 'denied',
    permitsDirectory: () => false,
    assignsCheckout: (repository, path) => checkouts.get(repository) === path,
  };
  const provideUrl = (registrations: Record<string, string>) => {
    const config = configured((next) => Object.assign(next, { projects: {}, registrations }));
    return { settings: async (): Promise<Settings> => ({ config, revision: 0, git }) };
  };
  const stopped = async (registrations: Record<string, string>): Promise<string | undefined> => {
    try {
      await confirmPermission(provideUrl(registrations), task, pinned);
      return undefined;
    } catch (error) {
      assert.ok(error instanceof WithdrawnError);
      assert.equal(error.code, 'scope');
      // The message is stored with the task, which others can read.
      assert.doesNotMatch(error.message, /git\.example/);
      return error.problem.code;
    }
  };

  assert.equal(await stopped({ stock: url }), undefined);
  assert.equal(await stopped({}), 'unregistered');
  assert.equal(await stopped({ stock: web }), 'moved');

  // Every step with the code uses the login of the operator, up to its publication.
  permissions.set(web, 'anonymous');
  assert.equal(await stopped({ stock: url }), 'forbidden');
  permissions.delete(web);
  assert.equal(await stopped({ stock: url }), 'forbidden');
  await assert.rejects(confirmPermission(provideUrl({ stock: url }), task, pinned), {
    // An operator who has removed the list has to learn that this is the reason.
    message: /git_access\.repositories を項目ごと消した場合/,
  });

  // The work does not follow the operator to another local copy.
  permissions.set(web, 'granted');
  checkouts.set(web, '/another');
  await assert.rejects(confirmPermission(provideUrl({ stock: url }), task, pinned), (error) => {
    assert.ok(error instanceof WithdrawnError);
    assert.equal(error.problem.code, 'forbidden');
    assert.match(error.message, /git_access\.checkouts を変えるか消した場合/);
    assert.doesNotMatch(error.message, /synthetic|another/);
    return true;
  });
  checkouts.delete(web);
  assert.equal(await stopped({ stock: url }), 'forbidden');
  checkouts.set(web, project.path);
  assert.equal(await stopped({ stock: url }), undefined);

  // Nothing about Git brings back the connection of an agent.
  const current = await provideUrl({ stock: url }).settings();
  const switched: Config = {
    ...current.config,
    providers: { codex: { auth } },
    agents: { lead: { provider: 'codex' } },
  };
  const settings = async (): Promise<Settings> => ({ ...current, config: switched });
  await assert.rejects(confirmPermission({ settings }, task, pinned), {
    code: 'scope',
    message: /providers のうち変えた項目を元の内容に戻し.*新しい依頼を作成/,
  });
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
