import assert from 'node:assert/strict';

import type { WorkspaceBackend } from '@sacty/contracts/backend';
import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Check, Request, Result, Usage } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Correction, Response, ResponseUse, Stage } from '@sacty/contracts/policy';
import type { Action, FeedbackMode, Pinned, PinnedProject, SharingMode, Task } from '@sacty/contracts/task';
import type { Delta, Files } from '@sacty/contracts/worktree';
import { index, owner, validateRequest } from '@sacty/domain/job';
import { deltaPaths } from '@sacty/domain/worktree';

import { step } from '../../src/engine/step.js';
import type { EngineDependencies } from '../../src/engine/turn.js';
import { evidence } from '../../src/evidence.js';
import { resolveReferences, type Sources } from '../../src/outputs.js';
import { considerPull } from '../../src/pulls/cycle.js';
import { addFeedback } from '../../src/records/feedback.js';
import { changeSharing } from '../../src/records/sharing.js';
import { createWorld, stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { createWorld as createEngineWorld, image } from '../engine/step-support.js';
import { requester } from '../support.js';

/** What a worker answers. Most of these tests are not about its usage. */
type Outcome = Omit<Result, 'usage'>;
const unused: Usage = { input_tokens: 0, output_tokens: 0 };

export const criterion = '在庫がなければ 0 を表示する';
export const base: Files = { 'src/stock.ts': file('-\n'), 'src/view.ts': file('一覧なし\n') };

export function edit(changes: Delta, summary = '表示を直しました'): Outcome {
  return { summary, changes };
}

export function pass(responses: Response[] = []): Outcome {
  return { judgment: { verdict: 'pass', action: '条件を満たします', responses } };
}

/** Orders a repair of a problem that the orchestrator has found on its own. */
export function change(correction: Correction): Outcome {
  return {
    judgment: { verdict: 'change', action: '表示を直します', responses: [], corrections: [correction] },
  };
}

/** Answers every signal that a decision is asked about in the same way. */
export function responses({ input }: Request, use: ResponseUse): Response[] {
  const refs = Object.values(input.reports ?? {}).flatMap(({ signals }) => Object.keys(signals));
  return refs.map((ref) => ({ ref, use, reason: '資料で確認しました' }));
}

/** The only request that waits for an answer, which has to be of this stage. */
export function only(requests: readonly Request[], stage: Stage): Request {
  assert.deepEqual(
    requests.map((request) => request.stage),
    [stage],
  );
  return requests[0];
}

/**
 * One task that people and workers move on through the real decisions and steps.
 * Every step reads the stored task again, as after a restart. Each operation
 * ends when nothing is left to do, with the requests that still wait for an
 * answer, in the order in which they were sent. `connect` can change what is
 * registered before the task is accepted, such as the providers.
 */
export function createHandover(
  project: PinnedProject = stock,
  connect?: (config: Config, pinned: Pinned) => void,
) {
  const world = createWorld(project);
  const engine = createEngineWorld();
  const { config, pinned, tasks } = world;
  config.defaults.concurrency = 4;
  pinned.roles.observe = pinned.roles.decide;
  pinned.roles.review = pinned.roles.decide;
  // Observers can only join a verification within its environment.
  if (project.overlap_observations === true) pinned.backend.workspace = 'task';
  connect?.(config, pinned);
  /** What a test can replace. */
  const secrets: EngineDependencies['secrets'] = {
    resolve: async () => 'synthetic',
    subscription: async () => JSON.stringify({ tokens: { access_token: 'synthetic' } }),
  };

  const environments = new Set<string>();
  const requests = new Map<string, Request>();
  const results = new Map<string, Result>();
  const passed = new Map<string, number>();
  const instance = 'container-1';
  const backend: WorkspaceBackend = {
    async ensure(spec) {
      environments.add(owner(spec));
    },
    async load(_spec, { commit, files }) {
      return index({ commit, files: files ?? {}, excluded: 0 });
    },
    async inspect(spec) {
      const { id } = spec;
      if (!environments.has(owner(spec))) return { id, phase: 'missing' };
      const result = results.get(id);
      if (result !== undefined) return { id, phase: 'finished', instance, result };
      if (!requests.has(id)) return { id, phase: 'ready', instance };
      return { id, phase: 'running', instance, passed_checks: passed.get(id) };
    },
    async submit({ id }, request) {
      validateRequest(request);
      requests.set(id, request);
      return { id, phase: 'running', instance };
    },
    async remove(spec) {
      environments.delete(owner(spec));
    },
  };
  const deps: EngineDependencies = {
    ...engine.deps,
    tasks,
    store: { ...engine.deps.store, objectOwners: async () => [] },
    settings: (signal) => world.outside.settings(signal),
    secrets,
    execution: { ...engine.deps.execution, open: async () => backend },
    async diff(_base, delta) {
      const paths = deltaPaths(delta);
      return { patch: canonicalJson(delta), paths, added: paths.length, deleted: 0 };
    },
    now: () => world.outside.time,
  };

  async function current(): Promise<Task> {
    return (await tasks.get('task')).task;
  }

  async function waiting(): Promise<Request[]> {
    const { active, peers = [] } = await current();
    const open = new Set([active, ...peers].map((attempt) => attempt?.spec.id));
    return [...requests.values()].filter(({ id }) => open.has(id) && !results.has(id));
  }

  async function settle(): Promise<Request[]> {
    for (let steps = 0; steps < 100; steps += 1) {
      if ((await step(deps, 'task', undefined)) !== 'stored') return waiting();
    }
    throw new Error('依頼が待機する状態になりません');
  }

  async function reply({ id }: Request, outcome: Outcome, usage: Usage = unused): Promise<Request[]> {
    results.set(id, { ...outcome, usage });
    return settle();
  }

  /** Runs the requested commands. The last ones fail, one for each given output of a failure. */
  async function verify(request: Request, ...failures: string[]): Promise<Request[]> {
    const { checks: commands = [] } = request;
    const passing = commands.length - failures.length;
    const checks = commands.map((command, i): Check => {
      const failed = i >= passing;
      const output = failed ? failures[i - passing] : '1 件成功';
      return { command, exit: failed ? 1 : 0, output, truncated: false, duration_ms: 1 };
    });
    return reply(request, { checks });
  }

  /** Has every waiting observer report that it found nothing. */
  async function observe(): Promise<Request[]> {
    const observers = await waiting();
    let open = observers;
    for (const request of observers) {
      assert.equal(request.stage, 'observe');
      open = await reply(request, { observation: { summary: '確認しました', signals: [] } });
    }
    return open;
  }

  return {
    config,
    deps,
    backend,
    environments,
    settle,
    current,
    /** One event for each revision of the task, in this order. */
    events: world.memory.events,
    /** Reads the evidence that the task has stored under a name. */
    async evidenceOf(name: string): Promise<unknown> {
      return JSON.parse(Buffer.from(await world.memory.object('task', name)).toString());
    },
    observe,
    reply,
    secrets,
    verify,

    async start(changes: Partial<Task> = {}): Promise<Request[]> {
      const lead = { respond: 'lead', plan: 'lead', implement: 'lead', observe: 'lead', decide: 'lead' };
      const task: Partial<Task> = {
        stage: 'implement',
        agent_names: lead,
        source_digest: digest(base),
        context_digest: digest(pinned.context),
        base_image: image,
        ...(project.carry_corrections === true && { carry_corrections: true }),
        ...changes,
      };
      await world.keep(task, [evidence('base', base)]);
      return settle();
    },

    async act(action: Omit<Action, 'revision'>): Promise<Request[]> {
      await world.act(await current(), action);
      return settle();
    },

    /** Stores what another part of the program does to the task, and goes on from there. */
    async store(change: (next: Task) => void): Promise<Request[]> {
      const stored = await tasks.get('task');
      const next = structuredClone(stored.task);
      change(next);
      await tasks.save(stored, next, { event: { kind: 'stored', detail: '' } });
      return settle();
    },

    /** Goes on from the stored look at the pull request, like the watcher does. */
    async consider(): Promise<Request[]> {
      const { signal } = new AbortController();
      await considerPull({ ...deps, github: world.deps.github }, await tasks.get('task'), signal);
      return settle();
    },

    /** Adds the assessment of a person to a record of the task. */
    async annotate(ref: string, mode: FeedbackMode): Promise<Request[]> {
      const { revision } = await current();
      const note = { revision, ref, mode, reason: '前提が誤っていました' };
      await addFeedback(deps, 'task', note, requester);
      return settle();
    },

    /** Stops or resumes the use of a result, which is the last one unless a test names another. */
    async share(mode: SharingMode, ref?: string): Promise<Request[]> {
      const { outputs = [], revision } = await current();
      await changeSharing(deps, ref ?? outputs.at(-1)?.ref ?? '', revision, mode, requester);
      return settle();
    },

    /** Reads a result as a new request that selects it would. */
    async reuse(ref: string): Promise<Sources> {
      return resolveReferences(deps, (await current()).input.project, [ref]);
    },

    /** Reports that a running verification has passed this many of its commands. */
    async progress({ id }: Request, count: number): Promise<Request[]> {
      passed.set(id, count);
      return settle();
    },

    /** Takes an edit through successful checks and empty reports to the next decision. */
    async present(author: Request, text: string): Promise<Request> {
      const outcome = edit({ 'src/stock.ts': file(text) });
      await verify(only(await reply(author, outcome), 'verify'));
      return only(await observe(), 'decide');
    },
  };
}
