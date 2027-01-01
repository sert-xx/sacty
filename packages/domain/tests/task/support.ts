import { digest as digestOf } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';
import type { Correction, DecisionRecord, Judgment, ResponseUse } from '@sacty/contracts/policy';
import type { Task } from '@sacty/contracts/task';

import { amendmentRevision, bindObservation, observerLenses } from '../../src/policy.js';
import { answersEarlier, judgmentBasis, target } from '../../src/task.js';

export function newTask(changes: Partial<Task> = {}): Task {
  return {
    id: 'task',
    revision: 9,
    created: 1,
    updated: 1,
    input: {
      project: 'stock',
      title: '在庫を表示する',
      request: '在庫がない商品も表示する',
      criteria: ['在庫がなければ 0 を表示する'],
      mode: 'quick',
      context: 'base',
      backend: 'local',
      lenses: ['acceptance'],
    },
    state: 'queued',
    stage: 'implement',
    base: 'b0',
    excluded: 0,
    context_digest: 'c0',
    branch: 'main',
    demo: false,
    agent_names: { decide: 'lead' },
    max_reworks: 2,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...changes,
  };
}

export function check(changes: Partial<Check> = {}): Check {
  return { command: ['node', '--test'], exit: 0, output: '', truncated: false, duration_ms: 1, ...changes };
}

/** Adds a version that passed its checks and that every observer has seen without a finding. */
export function withVersion(task: Task, digest: string, checks: Check[] = [check()]): Task {
  const next: Task = {
    ...task,
    stage: 'decide',
    candidate: {
      id: `id-${digest}`,
      digest,
      paths: ['src/stock.mjs'],
      added: 1,
      deleted: 1,
      summary: '下限を直した',
    },
    checks,
    checked: digest,
    check_seal: digestOf(checks),
  };
  return observed(next);
}

/** Binds the reports of the observers to the current version and criteria. */
export function observed(task: Task): Task {
  const reports = observerLenses().map((lens) => {
    return [lens, bindObservation({ summary: '確認した', signals: [] }, lens, target(task))] as const;
  });
  return { ...task, reports: Object.fromEntries(reports) };
}

export type Decided = Task & Required<Pick<Task, 'candidate' | 'checks' | 'reports' | 'decisions'>>;

/** Stores a judgment on the task as it is, like the one who accepts the reply. */
export function decide(task: Task, judgment: Partial<Judgment> = {}): Decided {
  const { candidate, checks = [], reports = {}, decisions = [] } = task;
  if (candidate === undefined) throw new Error('There is no version to decide on');
  const revision = task.revision + 1;
  const record: DecisionRecord = {
    id: `decision${decisions.length + 1}`,
    candidate_id: candidate.id,
    digest: candidate.digest,
    conditions_revision: amendmentRevision(task.amendments),
    ...judgmentBasis(task),
    judgment: { verdict: 'pass', action: '次の行動', responses: [], ...judgment },
    ...(answersEarlier(task) && { revision }),
  };
  return { ...task, candidate, checks, reports, revision, decisions: [...decisions, record] };
}

export function fix(name: string, ...refs: string[]): Correction {
  return {
    refs,
    basis: 'regression',
    source: `${name}の以前の結果`,
    example: `${name}の問題例`,
    expected: `${name}の必要な結果`,
  };
}

/** Answers earlier-1, earlier-2 and so on. */
export function replies(...uses: ResponseUse[]): Judgment['responses'] {
  return uses.map((use, i) => ({ ref: `earlier-${i + 1}`, use, reason: `${use}の理由` }));
}
