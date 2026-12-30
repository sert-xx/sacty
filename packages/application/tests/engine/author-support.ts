import { digest } from '@sacty/contracts/digest';
import type { Check, Manifest, Result } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Attempt, Pinned, PinnedProject, Task, Version } from '@sacty/contracts/task';
import type { Delta, File, Files } from '@sacty/contracts/worktree';
import { describe } from '@sacty/domain/job';
import { createFile, deltaPaths } from '@sacty/domain/worktree';

import type { CandidateDependencies } from '../../src/engine/candidate.js';
import { acceptImplementation } from '../../src/engine/implementation.js';
import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import type { CreateDiff } from '../../src/ports.js';
import { openTasks } from '../../src/tasks.js';
import type { Transition } from '../../src/transitions.js';
import { memoryStore, newTask, pinnedSettings } from '../support.js';
import { configured } from './step-support.js';

export const authorId = 'a'.repeat(32);

export function file(text: string): File {
  return createFile(Buffer.from(text));
}

export const base: Files = { 'src/stock.mjs': file('stock\n'), 'src/sum.mjs': file('sum\n') };

export function author(part?: number): Attempt {
  return {
    spec: { id: authorId, image: 'worker', stage: 'implement', ttl_seconds: 180 },
    ...(part !== undefined && { part }),
    digest: 'c0ffee',
    started: 1_000,
    deadline: 121_000,
    created: true,
    confirmed: true,
    dispatched: true,
  };
}

export function reply(changes: Delta, extra: Partial<Result> = {}): Result {
  return { summary: '下限を設けました', changes, usage: { input_tokens: 0, output_tokens: 0 }, ...extra };
}

/** The version that the patches of these tests lead to. Every change has its own patch. */
export function versionOf(delta: Delta): Version {
  return { delta, patch: canonicalJson(delta) };
}

const createDiff: CreateDiff = async (_base, delta) => {
  const paths = deltaPaths(delta);
  return { patch: versionOf(delta).patch, paths, added: paths.length, deleted: 0 };
};

/** A current candidate that has passed its checks. */
export function verifiedVersion(delta: Delta) {
  const version = versionOf(delta);
  const content = digest(version);
  const checks: Check[] = [{ command: ['npm', 'test'], exit: 0, output: '', truncated: false, duration_ms: 1 }];
  const paths = deltaPaths(delta);
  const task: Partial<Task> = {
    candidate: { id: 'first', digest: content, paths, added: paths.length, deleted: 0, summary: '最初の案' },
    checks,
    checked: content,
    check_seal: digest(checks),
  };
  return { content, task, objects: [evidence('version/first', version)] };
}

export interface Setup {
  task?: Partial<Task>;
  objects?: StoredObject[];
  project?: Partial<PinnedProject>;
  pinned?: Partial<Pinned>;
  diff?: CreateDiff;
  /** The kinds of the earlier events, oldest first. */
  events?: string[];
}

/** The base stays with the runtime, which only describes its files. */
export function remoteSource({ task, objects = [], ...setup }: Setup = {}): Setup {
  const entries = Object.entries(base).map(([name, content]) => [name, describe(content)] as const);
  const manifest: Manifest = {
    commit: 'c0ffee',
    entries: Object.fromEntries(entries),
    reserved_dirs: { 'src/private': true },
  };
  return {
    ...setup,
    task: {
      remote_source: true,
      source_digest: digest({}),
      manifest_digest: digest(manifest),
      ...task,
    },
    objects: [evidence('base', {}), evidence('manifest', manifest), ...objects],
  };
}

/** A running implementation. The task is frozen, so that no acceptance can change it. */
export function createTurn(setup: Setup = {}): { deps: CandidateDependencies; turn: Turn } {
  const { objects = [], events = [], diff = createDiff } = setup;
  const memory = memoryStore();
  for (const { name, data } of [evidence('base', base), ...objects]) {
    memory.contents.set(`task/${name}`, data);
  }
  const task: Task = {
    ...newTask({
      state: 'running',
      stage: 'implement',
      agent_names: { implement: 'lead', decide: 'lead' },
      source_digest: digest(base),
      active: author(),
    }),
    revision: 8,
    created: 1,
    updated: 1,
    ...setup.task,
  };
  const pinned = pinnedSettings(60);
  return {
    deps: {
      tasks: openTasks(memory),
      diff,
      store: {
        events: async () => events.map((kind, i) => ({ revision: i + 1, at: i, kind, detail: '' })),
      },
    },
    turn: {
      task: freeze(task),
      pinned: { ...pinned, ...setup.pinned, project: { ...pinned.project, ...setup.project } },
      settings: { config: configured(), revision: 0 },
      slots: 0,
    },
  };
}

export async function accept(setup: Setup, result: Result): Promise<Transition> {
  const { deps, turn } = createTurn(setup);
  return acceptImplementation(deps, turn, result);
}

/** The names of the originals that are stored together with the next state. */
export function stored({ change }: Transition): string[] {
  return (change.objects ?? []).map(({ name }) => name);
}

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
