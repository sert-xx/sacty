import type { Config, Environment, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Result } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import { StoreError, type Object as StoredObject, type Store } from '@sacty/contracts/store';
import type { Attempt, Candidate, Pinned, Preparation, Task, Version } from '@sacty/contracts/task';

import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import type { Images } from '../../src/ports.js';
import { openTasks } from '../../src/tasks.js';
import type { Transition } from '../../src/transitions.js';
import { memoryStore, newTask, pinnedSettings, requester } from '../support.js';

export const imageId = `sha256:${'a'.repeat(64)}`;
export const unit = ['npm', 'test'];
export const lint = ['npm', 'run', 'lint'];
/** Only runs for a change below src. */
export const types = ['npm', 'run', 'types'];

const stock: Project = {
  path: '/synthetic',
  branch: 'main',
  checks: [unit, lint],
  max_files: 0,
  max_lines: 0,
  environments: ['web'],
};
export const web: Environment = {
  image: 'web:stable',
  checks_on_change: [{ paths: ['src'], command: types }],
};

/** The environment as intake describes it, before its image has been fixed. */
export const named: Preparation = {
  name: 'web',
  image: web.image,
  reason: '依頼時の指定',
  survey: { commit: 'c0ffee', files: 1, bytes: 1, tests: 0 },
};
const image = { reference: web.image, id: imageId };
export const prepared: Preparation = { ...named, image: imageId, resolved: image, initial: image };

const version: Version = { delta: { 'src/stock.ts': { data: 'MA==' } }, patch: '+0\n' };
export const candidate: Candidate = {
  id: 'edit',
  digest: digest(version),
  paths: ['src/stock.ts'],
  added: 1,
  deleted: 0,
  summary: '0 を表示する',
};

export function check(command: string[], exit = 0, output = 'private-log'): Check {
  return { command, exit, output, truncated: false, duration_ms: 1 };
}

export function result(changes: Omit<Result, 'usage'>): Result {
  return { ...changes, usage: { input_tokens: 0, output_tokens: 0 } };
}

export function attempt(id: string, stage: Stage = 'verify'): Attempt {
  return {
    spec: { id, image: imageId, stage, ttl_seconds: 60 },
    digest: '',
    started: 1,
    deadline: 2,
    created: true,
    confirmed: true,
    dispatched: true,
  };
}

const unused = async (): Promise<never> => {
  throw new Error('この試験では使いません');
};

/** One store and the fixed settings of its tasks. A test can adjust them first. */
export function createWorld(adjust: (pinned: Pinned) => void = () => {}) {
  const pinned: Pinned = {
    ...pinnedSettings(60),
    environment: web,
    project: { ...stock, pages: undefined },
    backend: { kind: 'docker', image: imageId },
  };
  adjust(pinned);
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'lead',
      plan_agent: 'lead',
      review_agent: 'lead',
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 2,
    },
    projects: { stock },
    contexts: { base: {} },
    environments: { web },
    backends: { local: { kind: 'docker', image: 'worker' } },
    providers: {},
    agents: {},
  };
  const memory = memoryStore();
  const objectOwners = async (name: string): Promise<string[]> =>
    [...memory.contents.keys()].filter((key) => key.endsWith(`/${name}`)).map((key) => key.split('/', 1)[0]);
  const store: Store = {
    ...memory,
    shared: false,
    objectOwners,
    async objectOwner(name) {
      const owner = (await objectOwners(name)).at(0);
      if (owner === undefined) throw new StoreError('not_found');
      return owner;
    },
    revisions: unused,
    positions: unused,
    events: unused,
    workset: unused,
    scan: unused,
    page: unused,
    withLease: unused,
    close: unused,
  };
  const images: Images = {
    resolve: async (_backend, { image: reference }) => ({ reference, id: imageId }),
  };
  const settings = { config, revision: 0 };
  const tasks = openTasks(store);
  const deps = { tasks, store, images, settings: async () => settings };

  function draft(changes: Partial<Task> = {}): Task {
    const base = newTask({ pin_digest: digest(pinned), environment: prepared });
    const input = { ...base.input, mode: 'quick' as const, environment: 'web' };
    return { ...base, input, revision: 0, created: 0, updated: 0, ...changes };
  }

  async function keep(task: Task, objects: StoredObject[] = []): Promise<Task> {
    const change = { event: { kind: 'saved', detail: '' }, objects: [evidence('pin', pinned), ...objects] };
    const request = { key: task.id, input_hash: task.id };
    return (await tasks.create(request, { ...task, created_by: requester }, change)).task;
  }

  return {
    deps,
    memory,
    pinned,
    draft,
    keep,
    turn: (task: Task, fixed = pinned): Turn => ({ task, pinned: fixed, settings, slots: 1 }),

    /** A stored task whose current version is being verified. */
    edited(changes: Partial<Task> = {}): Promise<Task> {
      const task = draft({
        state: 'running',
        stage: 'verify',
        candidate,
        active: attempt('verify'),
        ...changes,
      });
      return keep(task, [evidence('version/edit', version)]);
    },

    /** Stores a transition once its attempt has been removed, with the attempt that follows it. */
    async save(task: Task, { next, change }: Transition, active?: Attempt): Promise<Task> {
      const { after, ...rest } = next;
      const settled: Task = { ...rest, state: active === undefined ? (after ?? next.state) : 'running' };
      delete settled.active;
      if (active !== undefined) settled.active = active;
      return (await tasks.save(await tasks.get(task.id), settled, change)).task;
    },
  };
}

export type World = ReturnType<typeof createWorld>;
