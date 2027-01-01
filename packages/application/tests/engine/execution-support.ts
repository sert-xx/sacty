import assert from 'node:assert/strict';

import type { WorkspaceBackend } from '@sacty/contracts/backend';
import { digest } from '@sacty/contracts/digest';
import type { Request, Result, Source, Spec, Status } from '@sacty/contracts/job';
import type { Attempt, Candidate, Pinned, Space, Task, Version } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { index, validateRequest } from '@sacty/domain/job';
import { createFile } from '@sacty/domain/worktree';

import type { EngineDependencies, Outcome, Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import { packObjects } from '../../src/pack.js';
import type { Settings } from '../../src/ports.js';
import type { NewTask, StoredTask } from '../../src/tasks.js';
import type { Transition } from '../../src/transitions.js';
import { newTask, pinnedSettings } from '../support.js';
import { attempt, configured, createWorld } from './step-support.js';

const commit = 'a'.repeat(40);
const environment = { runtime: 'e'.repeat(32), instance: 'container-1' };
export const files: Files = { 'src/stock.mjs': createFile(Buffer.from('export const left = 1;\n')) };
const version: Version = {
  delta: { 'src/stock.mjs': createFile(Buffer.from('export const left = 0;\n')) },
  patch: '--- a/src/stock.mjs\n+++ b/src/stock.mjs\n',
};
export const candidate: Candidate = {
  id: 'd'.repeat(32),
  digest: digest(version),
  paths: ['src/stock.mjs'],
  added: 1,
  deleted: 1,
  summary: '0 を表示する',
};

/** Two checks, so that observers may start during the last one. */
export const pinned: Pinned = {
  ...pinnedSettings(60),
  project: {
    path: '/synthetic',
    branch: 'main',
    checks: [
      ['node', '--test'],
      ['node', 'lint.mjs'],
    ],
    max_files: 0,
    max_lines: 0,
    overlap_observations: true,
  },
  backend: { kind: 'docker', image: 'worker', workspace: 'task' },
};

export const space: Space = {
  spec: { ...environment, id: 'f'.repeat(32), image: 'worker', stage: 'implement', ttl_seconds: 180 },
  loaded: true,
  expires: 1_800_000,
};

export const failed: Result = {
  problem: { code: 'cli', message: '担当の処理が終了しました。' },
  usage: { input_tokens: 3, output_tokens: 2 },
};

/** A confirmed attempt in the shared environment. */
export function shared(id: string, changes: Partial<Attempt> = {}, spec: Partial<Spec> = {}): Attempt {
  const plain = attempt(id, { digest: candidate.digest, ...changes });
  return { ...plain, spec: { ...plain.spec, ...environment, stage: 'verify', ...spec } };
}

export function transitionOf(outcome: Outcome | { result: Result }): Transition {
  assert.ok(typeof outcome === 'object' && 'next' in outcome);
  return outcome;
}

/** Like a manager, which only accepts work for an environment that the caller has observed. */
function requireObserved({ instance }: Spec): void {
  if (instance === environment.instance) return;
  throw Object.assign(new Error('実行先の応答が契約に一致しません'), { code: 'invalid' });
}

/**
 * One task and an environment that starts every attempt only once, however
 * often its request arrives. `packs` has the files that the settings name.
 */
export function createExecution(fixed: Pinned = pinned, packs: Record<string, Files> = {}) {
  const world = createWorld();
  const calls: string[] = [];
  const started = new Set<string>();
  const requests: Request[] = [];
  const sources: Source[] = [];
  /** What a test can replace or read. */
  const outside = {
    now: 2_000,
    exists: true,
    files,
    concurrency: 4,
    /** What becomes of a source on its way to the runtime. */
    relay: (source: Source): Source => source,
    answer: async (): Promise<void> => {},
    remove: async (): Promise<void> => {},
    inspect: async ({ id }: Spec): Promise<Status> => {
      if (!outside.exists) return { id, phase: 'missing' };
      return { id, phase: started.has(id) ? 'running' : 'ready', instance: environment.instance };
    },
  };
  const backend: WorkspaceBackend = {
    async ensure() {
      calls.push('ensure');
      outside.exists = true;
    },
    inspect: (spec) => outside.inspect(spec),
    async load(spec, sent) {
      requireObserved(spec);
      calls.push('load');
      sources.push(sent);
      const source = outside.relay(sent);
      const excluded = source.files === null ? 3 : 0;
      return index({ commit: source.commit, files: source.files ?? outside.files, excluded }, source.pack);
    },
    async submit(spec, request) {
      requireObserved(spec);
      const { id } = spec;
      validateRequest(request);
      requests.push(request);
      if (!started.has(id)) calls.push('start');
      started.add(id);
      await outside.answer();
      return { id, phase: 'running', instance: environment.instance };
    },
    async remove({ image }) {
      calls.push(`remove ${image}`);
      await outside.remove();
      outside.exists = false;
    },
  };

  function settings(): Settings {
    const config = configured(outside.concurrency);
    config.projects = { stock: fixed.project };
    config.backends = { local: fixed.backend };
    return { config, revision: 0 };
  }
  const deps: EngineDependencies = {
    ...world.deps,
    settings: async () => settings(),
    execution: {
      ...world.deps.execution,
      open: async ({ image }) => ({
        ...backend,
        async inspect(spec) {
          // Like the real one, it only knows attempts with the configured image.
          assert.equal(spec.image, image);
          return backend.inspect(spec);
        },
      }),
    },
    now: () => outside.now,
  };

  return {
    calls,
    deps,
    outside,
    requests,
    sources,

    turn: (task: Task, slots = 2): Turn => ({ task, pinned: fixed, settings: settings(), slots }),

    /** Stores a version that waits for its verification. */
    keep(changes: Partial<NewTask> = {}): Promise<StoredTask> {
      const base = fixed.project.source === 'github' ? {} : files;
      const task = newTask({
        state: 'running',
        stage: 'verify',
        base: commit,
        source_digest: digest(base),
        pin_digest: digest(fixed),
        context_digest: digest(fixed.context),
        candidate,
        ...changes,
      });
      const objects = [
        evidence('pin', fixed),
        evidence('base', base),
        evidence(`version/${candidate.id}`, version),
        ...packObjects(fixed, packs),
      ];
      const event = { kind: 'created', detail: '' };
      return deps.tasks.create({ key: 'key', input_hash: 'hash' }, task, { event, objects });
    },

    save: (stored: StoredTask, { next, change }: Transition): Promise<StoredTask> =>
      deps.tasks.save(stored, next, change),
  };
}

/** The manifest of the base that the environment has already loaded. */
export const manifestDigest = digest(index({ commit, files, excluded: 0 }));
