import assert from 'node:assert/strict';

import type { Comparison } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Problem, Request, Sample } from '@sacty/contracts/job';
import type { DecisionRecord, Judgment, Lens, Reports, Signal, Stage } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type {
  Assignment,
  Attempt,
  BehaviorRun,
  Candidate,
  Pinned,
  PinnedProject,
  Task,
  Version,
} from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { startRun } from '@sacty/domain/behavior';
import { bindObservation, observerLenses, repairText } from '@sacty/domain/policy';
import { criteria, judgmentBasis, target } from '@sacty/domain/task';
import { createFile } from '@sacty/domain/worktree';

import { buildRequest } from '../../src/engine/request.js';
import type { Turn } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import type { Settings } from '../../src/ports.js';
import { openTasks, type NewTask } from '../../src/tasks.js';
import { memoryStore, newTask, pinnedSettings } from '../support.js';
import { configured, unused } from './step-support.js';

const event = { kind: 'saved', detail: '' };
const edited = 'src/stock.mjs';

export const criterion = '在庫がなければ 0 を表示する';
export const secret = 'synthetic-secret';
export const attemptId = 'a'.repeat(32);
export const files: Files = { [edited]: createFile(Buffer.from('export const left = 1;\n')) };
export const version: Version = {
  delta: { [edited]: createFile(Buffer.from('export const left = 0;\n')) },
  patch: `--- a/${edited}\n+++ b/${edited}\n`,
};
export const candidate: Candidate = {
  id: 'd'.repeat(32),
  digest: digest(version),
  paths: [edited],
  added: 1,
  deleted: 1,
  summary: '下限を 0 にしました',
};

const role: Assignment = { agent: { provider: 'claude' }, auth: { mode: 'api-key', secret: 'env:MODEL_KEY' } };
const roles: Stage[] = ['choose', 'respond', 'plan', 'implement', 'review', 'observe', 'decide'];
const guided: Stage[] = ['respond', 'plan', 'implement', 'review', 'decide'];

/** Every stage has a worker. The rules of a stage name it as their source. */
export const pinned: Pinned = {
  ...pinnedSettings(60),
  project: {
    path: '/synthetic',
    branch: 'main',
    checks: [
      ['npm', 'test'],
      ['npm', 'run', 'lint'],
    ],
    max_files: 0,
    max_lines: 0,
  },
  context: Object.fromEntries(
    guided.map((stage) => [stage, { rules: [{ source: stage, text: `${stage} の規約` }], skills: {} }]),
  ),
  roles: Object.fromEntries(roles.map((stage) => [stage, role])),
};

export function check(command: string[], exit = 0, output = '成功'): Check {
  return { command, exit, output, truncated: false, duration_ms: 1 };
}

const checks = pinned.project.checks.map((command) => check(command));
/** Every check has passed on the candidate. */
export const passed: Partial<NewTask> = {
  candidate,
  checks,
  checked: candidate.digest,
  check_seal: digest(checks),
};

/** What the three observers have reported on the candidate. */
export function reported(signals: Partial<Record<Lens, Signal[]>> = {}): Reports {
  return Object.fromEntries(
    observerLenses().map((lens) => {
      const observation = { summary: '確認しました', signals: signals[lens] ?? [] };
      return [lens, bindObservation(observation, lens, candidate.digest)];
    }),
  );
}

/** Records a ruling on the current evidence, like its acceptance does. */
export function decide(next: Task, judgment: Judgment): StoredObject {
  const { decisions = [] } = next;
  const id = `decide-${decisions.length + 1}`;
  const { id: candidate_id, digest: judged } = candidate;
  const record: DecisionRecord = { id, candidate_id, digest: judged, ...judgmentBasis(next), judgment };
  next.decisions = [...decisions, record];
  next.repair = repairText(record);
  return evidence(`decision/${id}`, record);
}

export const comparison: Comparison = { command: ['/usr/bin/node', 'probe.mjs'], input: '数量を指定します' };
export const operation = { probe_id: 'probe-1', summary: '2 件の出庫', input: '{"qty":2}' };

export function sample(value: string): Sample {
  return { key: digest(value), status: 'ok', value };
}

/** A comparison of the current version. Without an operation, an observer still has to propose one. */
export function compared(next: Task, changes: Partial<BehaviorRun> = {}): BehaviorRun {
  return { ...startRun(next, criteria(next), comparison, pinned.backend.image), ...changes };
}

export interface Setup {
  changes?: Partial<NewTask>;
  project?: Partial<PinnedProject>;
  fixed?: Partial<Pinned>;
  attempt?: Partial<Attempt>;
}

/** One running task whose attempt waits for its request. */
export async function createWorld({ changes, project, fixed, attempt }: Setup = {}) {
  const store = memoryStore();
  const tasks = openTasks(store);
  const pin: Pinned = { ...pinned, ...fixed, project: { ...pinned.project, ...project } };
  const config = configured();
  config.projects = { stock: pin.project };
  const settings: Settings = { config, revision: 0 };
  /** What a test can replace. */
  const outside = {
    now: 2_000,
    resolve: async (_ref: string): Promise<string> => secret,
    subscription: async (_path: string): Promise<string> => unused(),
  };
  const deps = {
    tasks,
    settings: async () => settings,
    secrets: {
      resolve: (ref: string) => outside.resolve(ref),
      subscription: (path: string) => outside.subscription(path),
    },
    now: () => outside.now,
  };

  const draft = newTask({
    state: 'running',
    source_digest: digest(files),
    pin_digest: digest(pin),
    context_digest: digest(pin.context),
    ...changes,
  });
  draft.active = {
    spec: { id: attemptId, image: 'worker', stage: draft.stage, ttl_seconds: 180 },
    digest: target({ ...draft, revision: 1, created: 0, updated: 0 }),
    started: 1_000,
    deadline: 121_000,
    created: true,
    confirmed: false,
    dispatched: true,
    ...attempt,
  };
  const originals = [
    evidence('pin', pin),
    evidence('base', files),
    evidence(`version/${candidate.id}`, version),
  ];
  let stored = await tasks.create({ key: 'key', input_hash: 'hash' }, draft, { event, objects: originals });

  const turn = (): Turn => ({ task: stored.task, pinned: pin, settings, slots: 1 });
  const build = (signal?: AbortSignal) => buildRequest(deps, turn(), signal);

  return {
    store,
    deps,
    config,
    outside,
    turn,
    build,
    current: (): Task => stored.task,

    async request(): Promise<Request> {
      const built = await build();
      assert.ok('request' in built, 'problem' in built ? built.problem.message : undefined);
      return built.request;
    },

    async problem(): Promise<Problem> {
      const built = await build();
      assert.ok('problem' in built);
      return built.problem;
    },

    /** Saves a change together with the originals that it returns. */
    async edit(change: (next: Task) => StoredObject[] | undefined): Promise<void> {
      const next = structuredClone(stored.task);
      const objects = change(next) ?? [];
      stored = await tasks.save(stored, next, { event, objects });
    },

    /** Stores an earlier task of the project with one result. */
    async deliver(id: string, add: (draft: NewTask) => StoredObject): Promise<void> {
      const earlier = newTask({ id, state: 'delivered', pin_digest: digest(pin) });
      const objects = [evidence('pin', pin), add(earlier)];
      await tasks.create({ key: id, input_hash: id }, earlier, { event, objects });
    },

    /** Stops the use of everything that an earlier task has delivered. */
    async withdraw(id: string): Promise<void> {
      const source = await tasks.get(id);
      const next = structuredClone(source.task);
      for (const output of next.outputs ?? []) output.withdrawn = true;
      await tasks.save(source, next, { event });
    },
  };
}
