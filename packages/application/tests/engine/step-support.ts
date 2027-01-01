import type { Backend } from '@sacty/contracts/backend';
import type { Agent, Auth, Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Spec, Status } from '@sacty/contracts/job';
import type { Store } from '@sacty/contracts/store';
import type { Attempt, EnvironmentImage, Pinned, Task } from '@sacty/contracts/task';

import type { EngineDependencies } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import type { Settings } from '../../src/ports.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from '../support.js';

const auth: Auth = { mode: 'subscription' };
const agent: Agent = { provider: 'codex' };

export const pinned: Pinned = {
  ...pinnedSettings(60),
  roles: { respond: { agent, auth }, decide: { agent, auth } },
};

/** What the image of the backend names while a task is prepared. */
export const image: EnvironmentImage = { reference: 'worker', id: `sha256:${'a'.repeat(64)}` };

/** The settings that every task of these tests was accepted under. */
export function configured(concurrency = 2): Config {
  return {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'lead',
      plan_agent: 'lead',
      review_agent: 'lead',
      orchestrator: 'lead',
      timeout_seconds: 60,
      concurrency,
      max_reworks: 2,
    },
    projects: { stock: pinned.project },
    contexts: { base: {} },
    providers: { codex: { auth } },
    agents: { lead: agent },
    backends: { local: pinned.backend },
  };
}

export async function unused(): Promise<never> {
  throw new Error('この試験では使いません');
}

/** An attempt on the unchanged base that a worker has accepted. */
export function attempt(id: string, changes: Partial<Attempt> = {}): Attempt {
  return {
    spec: { id: id.repeat(32), image: 'worker', stage: 'respond', ttl_seconds: 180 },
    digest: 'c0ffee',
    started: 1_000,
    deadline: 121_000,
    created: true,
    confirmed: true,
    dispatched: true,
    ...changes,
  };
}

/** One store with one task, and a backend that notes every call. */
export function createWorld() {
  const memory = memoryStore();
  let leases = 0;
  const store: Store = {
    ...memory,
    shared: false,
    revisions: unused,
    positions: unused,
    workset: unused,
    scan: unused,
    events: unused,
    objectOwner: unused,
    objectOwners: unused,
    page: unused,
    withLease(signal, work) {
      leases += 1;
      return work(signal);
    },
    close: async () => {},
  };
  /** What a test can replace. */
  const outside = {
    settings: async (): Promise<Settings> => ({ config: configured(), revision: 0 }),
    inspect: async ({ id }: Spec): Promise<Status> => ({ id, phase: 'starting' }),
  };
  const calls: string[] = [];
  const backend: Backend = {
    ensure: unused,
    submit: unused,
    inspect(spec) {
      calls.push(`inspect ${spec.id[0]}`);
      return outside.inspect(spec);
    },
    async remove(spec) {
      calls.push(`remove ${spec.id[0]}`);
    },
  };
  const deps: EngineDependencies = {
    tasks: openTasks(memory),
    pages: {
      destination: () => {
        throw new Error();
      },
      pageId: () => {
        throw new Error();
      },
      prepare: () => {
        throw new Error();
      },
      apply: unused,
      reconcile: unused,
      confirmUnwritten: unused,
    },
    store,
    settings: () => outside.settings(),
    secrets: { resolve: unused, subscription: unused },
    images: { resolve: async () => image },
    execution: {
      open: async () => backend,
      publisher: () => {
        throw new Error('この試験では公開しません');
      },
    },
    diff: unused,
    now: () => 2_000,
  };

  return {
    memory,
    outside,
    calls,
    deps,
    leases: () => leases,

    async keep(changes: Partial<NewTask> = {}): Promise<Task> {
      const stored = await deps.tasks.create(
        { key: 'key', input_hash: 'hash' },
        newTask({ pin_digest: digest(pinned), ...changes }),
        { event: { kind: 'created', detail: '' }, objects: [evidence('pin', pinned)] },
      );
      return stored.task;
    },

    async current(): Promise<Task> {
      return (await deps.tasks.get('task')).task;
    },
  };
}
