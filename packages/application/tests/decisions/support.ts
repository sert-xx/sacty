import type { Agent, Auth, Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { DecisionRecord, Judgment } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type {
  Action,
  Attempt,
  Creator,
  Pinned,
  PinnedProject,
  SharingMode,
  Task,
  Version,
} from '@sacty/contracts/task';
import { bindObservation, observerLenses } from '@sacty/domain/policy';
import { judgmentBasis, target } from '@sacty/domain/task';
import { recordVerification } from '@sacty/domain/verification';

import { createDecisions } from '../../src/decisions.js';
import { evidence } from '../../src/evidence.js';
import { addResponse } from '../../src/outputs.js';
import type { Execution, GitHub, ReadSettings, Release } from '../../src/ports.js';
import { changeSharing } from '../../src/records/sharing.js';
import { openTasks } from '../../src/tasks.js';
import { memoryStore, newTask, pinnedSettings, requester } from '../support.js';

const auth: Auth = { mode: 'subscription' };
const agent: Agent = { provider: 'codex' };

export const stock: PinnedProject = {
  path: '/synthetic',
  branch: 'main',
  github: 'example/stock',
  checks: [['npm', 'test']],
  max_files: 0,
  max_lines: 0,
};
export const version: Version = { delta: { 'src/stock.ts': { data: 'MA==' } }, patch: '+0\n' };
export const draftUrl = 'https://github.com/example/stock/pull/1';
/** The commit of that draft as it was published. */
export const draftHead = 'c'.repeat(40);

export const attempt: Attempt = {
  spec: { id: 'verify', image: 'worker', stage: 'verify', ttl_seconds: 60 },
  digest: digest(version),
  started: 1,
  deadline: 2,
  created: true,
  confirmed: true,
  dispatched: true,
};

/** What a test can replace while the task exists. */
interface Outside {
  time: number;
  settings: ReadSettings;
  publish: GitHub['publish'];
  /** Only a task whose change is approved on GitHub asks for it. */
  inspect: NonNullable<GitHub['inspectPullRequest']>;
  publisher: Execution['publisher'];
}

/** One store with one accepted task, and settings that a test can change afterwards. */
export function createWorld(project: PinnedProject = stock) {
  const assignment = { agent, auth };
  const pinned: Pinned = {
    ...pinnedSettings(60),
    project,
    roles: { respond: assignment, plan: assignment, implement: assignment, decide: assignment },
  };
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
    projects: { stock: project },
    contexts: { base: {} },
    backends: { local: pinned.backend },
    providers: { codex: { auth } },
    agents: { lead: agent },
  };
  const memory = memoryStore();
  const tasks = openTasks(memory);
  const releases: Release[] = [];
  const outside: Outside = {
    time: 1_000_000,
    settings: async () => ({ config, revision: 0 }),
    publish: async () => draftUrl,
    inspect: async () => ({ head: draftHead, status: 'open', draft: true }),
    publisher: () => {
      throw new Error('この実行先からは公開できません');
    },
  };
  const unused = async (): Promise<never> => {
    throw new Error('この試験では使いません');
  };
  const deps: Parameters<typeof createDecisions>[0] = {
    tasks,
    settings: (signal) => outside.settings(signal),
    now: () => outside.time,
    execution: { open: unused, publisher: (backend) => outside.publisher(backend) },
    github: {
      issue: unused,
      publish(release, signal) {
        releases.push(release);
        return outside.publish(release, signal);
      },
      inspectPullRequest: (release, url, signal) => outside.inspect(release, url, signal),
    },
  };
  const decisions = createDecisions(deps);

  function draft(changes: Partial<Task>): Task {
    return {
      ...newTask({
        github: project.github,
        pin_digest: digest(pinned),
        agent_names: { respond: 'lead', plan: 'lead', implement: 'lead', decide: 'lead' },
      }),
      revision: 0,
      created: 0,
      updated: 0,
      ...changes,
    };
  }

  async function keep(changes: Partial<Task>, objects: StoredObject[] = []): Promise<Task> {
    const task = { ...draft(changes), created_by: requester };
    const stored = await tasks.create({ key: 'key', input_hash: 'hash' }, task, {
      event: { kind: 'created', detail: '' },
      objects: [evidence('pin', pinned), ...objects],
    });
    return stored.task;
  }

  return {
    config,
    deps,
    memory,
    tasks,
    outside,
    releases,
    pinned,
    keep,

    /** A version whose checks passed and that the orchestrator has judged. */
    judged(
      changes: Partial<Task> = {},
      judgment: Partial<Judgment> = {},
      edited: Version = version,
    ): Promise<Task> {
      const content = digest(edited);
      const checks = project.checks.map((command) => ({
        command,
        exit: 0,
        output: '1 件成功',
        truncated: false,
        duration_ms: 1,
      }));
      const next = draft({
        state: 'ready',
        stage: 'decide',
        candidate: {
          id: 'edit',
          digest: content,
          paths: Object.keys(edited.delta).sort(),
          added: 1,
          deleted: 0,
          summary: '0 を表示する',
        },
        checks,
        checked: content,
        check_seal: digest(checks),
        ...changes,
      });
      const active = { ...attempt, digest: content };
      const { verification } = recordVerification({ ...next, active }, checks, undefined);
      next.verifications = [verification];
      const reports = observerLenses().map((lens) =>
        bindObservation({ summary: '確認しました', signals: [] }, lens, target(next)),
      );
      next.reports = Object.fromEntries(reports.map((report) => [report.lens, report]));
      const decision: DecisionRecord = {
        id: 'decide',
        candidate_id: 'edit',
        digest: content,
        ...judgmentBasis(next, []),
        judgment: { verdict: 'pass', action: '条件を満たします', responses: [], ...judgment },
      };
      next.decisions = [decision];
      return keep(next, [
        evidence('version/edit', edited),
        evidence('checks/verify', { digest: content, checks }),
        evidence('decision/decide', decision),
      ]);
    },

    /** Delivers "origin@1", an answer that the accepted task can name in `input.from`. */
    async origin(): Promise<void> {
      const next = { ...draft({ id: 'origin', state: 'delivered' }), created_by: requester };
      const answer = { reason: '', answer: '表示の調査', evidence: [], assumptions: [], unknowns: [] };
      const objects = [evidence('pin', pinned), addResponse(next, answer, {}, false)];
      const event = { kind: 'created', detail: '' };
      await tasks.create({ key: 'origin', input_hash: 'origin' }, next, { event, objects });
    },

    /** Stops or resumes the use of a result by its reference. */
    async share(ref: string, mode: SharingMode): Promise<Task> {
      const { revision } = (await tasks.get(ref.split('@', 1)[0])).task;
      return changeSharing(deps, ref, revision, mode, requester);
    },

    /** The person who made the request acts, unless a test names another one. */
    act(
      task: Task,
      action: Omit<Action, 'revision'>,
      signal?: AbortSignal,
      by: Creator = requester,
    ): Promise<Task> {
      return decisions.act(task.id, { ...action, revision: task.revision }, by, signal);
    },
  };
}

export type World = ReturnType<typeof createWorld>;
