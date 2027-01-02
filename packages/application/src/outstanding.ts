import type { Subscription } from '@sacty/contracts/automation';
import { isStoreError, type OpenedStore, type RegisterBook } from '@sacty/contracts/store';
import { State, type DamagedTask, type PendingPage, type Task } from '@sacty/contracts/task';
import { completed } from '@sacty/domain/audit/delivery';
import { name } from '@sacty/domain/job';
import { publishesItself } from '@sacty/domain/task';

import { ApplicationError } from './errors.js';
import { readEntry } from './tasks.js';

/** Why a person has to look at a task before the work goes on elsewhere. */
export const Concern = {
  /** Nobody knows whether GitHub has the pull request. */
  pull: 'pull',
  /** Nobody knows whether the page was written. */
  page: 'page',
  /** A request may have reached the remote service, even on a finished task. */
  review: 'review',
  append: 'append',
  operation: 'operation',
  service: 'service',
  notification: 'notification',
  /** A scheduled notification can still write without another human decision. */
  notify: 'notify',
  /** A person ended an uncertain write. Its traces still need checking. */
  unchecked: 'unchecked',
  /** Nothing can be told about the task, not even whether one of the others applies. */
  damaged: 'damaged',
  /** An attempt or its environment may still exist. */
  environment: 'environment',
  /** The next start of the scheduler goes on with it. */
  queued: 'queued',
  /** A publication was started and has ended without a confirmed pull request. */
  earlier: 'earlier',
  /** It waits for a person, and no publication was ever started. */
  waiting: 'waiting',
} as const;
export type Concern = (typeof Concern)[keyof typeof Concern];

/** These have to be settled first. The others are left to the judgment of a person. */
const unsettled: ReadonlySet<Concern> = new Set([
  'pull',
  'page',
  'damaged',
  'environment',
  'queued',
  'review',
  'append',
  'operation',
  'service',
  'notification',
  'notify',
]);

/** What is needed to find the task and its traces elsewhere. Nothing of its content but the title. */
export interface OutstandingTask {
  id: string;
  revision: number;
  /** The last stored one, also of a damaged task. */
  state: State;
  /** Never empty. */
  concerns: Concern[];
  // Absent if the task is damaged.
  project?: string;
  title?: string;
  backend?: string;
  /** Zero for a request without an issue, as in the name of the branch. */
  issue?: number;
  github?: string;
  page?: Pick<PendingPage, 'target' | 'edition' | 'id'>;
  /** The names of the containers that may exist. A publisher is never among them. */
  containers?: string[];
  /** The state that follows the removal of the environment. After `queued`, an agent can run again. */
  after?: State;
}

interface ActiveRule {
  id: string;
  revision: number;
  kind: Subscription['kind'];
}
export interface Outstanding {
  /** Includes recurring schedules. Does not include destinations, query text or credentials. */
  activeRules?: ActiveRule[];
  /** Other hosts can use the same journal. Those that only wait for their turn cannot be noticed. */
  shared: boolean;
  /** Every task of the journal, damaged ones included. */
  total: number;
  /** The last change of any task. Absent without a task. */
  updated?: number;
  /** The readable tasks by state. */
  states: Partial<Record<State, number>>;
  /** How many of the tasks below have to be settled first. */
  unsettled: number;
  /**
   * A remote trace may remain after a person ended the operation. The ledger
   * cannot show a manual check, so this alone does not increase unsettled.
   */
  unverified: number;
  /** In the order of their IDs. Finished tasks are only counted. */
  tasks: OutstandingTask[];
}

const messages = {
  running:
    'この保存先の実行権を取れないため、確認していません。up、serve、work のいずれかがまだ動いています。同じ保存先を使うものをすべて止めてから、もう一度確かめてください。共有 DB で強制終了した直後なら、20 秒ほど待ってください',
  changed:
    '確認している間に依頼が更新されたため、結果を出していません。画面と CLI からの操作もすべて止めてから、もう一度確かめてください',
} as const;

/** The body of a task can be large, so only a few are held at a time. */
const batch = 50;

const known: ReadonlySet<string> = new Set(Object.values(State));
const occupied: ReadonlySet<State> = new Set(['running', 'stopping', 'cleaning']);
const waiting: ReadonlySet<State> = new Set(['paused', 'blocked', 'proposal', 'ready', 'approved']);

/**
 * Goes through every task to find what is still open, while no scheduler can
 * run. It changes no task and contacts nothing but the journal. Whatever keeps
 * it from seeing all of them is an error, never a shorter result.
 */
export async function findOutstanding(
  store: Pick<OpenedStore, 'shared' | 'withLease' | 'scan' | 'saves' | 'registers'>,
  signal: AbortSignal,
): Promise<Outstanding> {
  try {
    return await store.withLease(signal, async (active) => {
      const before = await store.saves();
      const rules = await intake(store.registers, active);
      const found = await scan(store, active);
      if (rules.active.length) found.activeRules = rules.active;
      // The lease does not keep a person from storing a decision.
      // Subscription changes are outside the task journal, including a pause or resumption.
      if ((await intake(store.registers, active)).stamp !== rules.stamp || (await store.saves()) !== before)
        throw new ApplicationError('conflict', messages.changed);
      return found;
    });
  } catch (error) {
    if (!isStoreError(error, 'lease')) throw error;
    throw new ApplicationError('action', messages.running, { cause: error });
  }
}

async function intake(db: RegisterBook, signal: AbortSignal) {
  const index = await db.read('index', 'rule');
  const active: ActiveRule[] = [];
  const versions = [index?.revision ?? 0];
  const unreadable = () =>
    new ApplicationError(
      'action',
      '自動受付の記録を読めないため、停止を確認できません。inbox と保存先を確かめてください',
    );
  if (index && !Array.isArray(index.body?.ids)) throw unreadable();
  for (const id of index?.body.ids ?? []) {
    signal.throwIfAborted();
    if (typeof id !== 'string' || !id) throw unreadable();
    const rule = await db.read('rule', id);
    if (!rule || rule.body?.id !== id) throw unreadable();
    const { paused, subscription } = rule.body;
    const kind = subscription?.kind;
    if (
      (kind !== 'schedule' && kind !== 'github' && kind !== 'jira') ||
      (paused !== undefined && !Number.isSafeInteger(paused))
    )
      throw unreadable();
    versions.push(rule.revision);
    if (paused === undefined) active.push({ id, revision: rule.revision, kind });
  }
  return { active, stamp: versions.join('/') };
}

async function scan(store: Pick<OpenedStore, 'shared' | 'scan'>, signal: AbortSignal): Promise<Outstanding> {
  const { shared } = store;
  const found: Outstanding = { shared, total: 0, states: {}, unsettled: 0, unverified: 0, tasks: [] };
  for (let after = ''; ;) {
    signal.throwIfAborted();
    const records = await store.scan(after, batch);
    const last = records.at(-1);
    if (last === undefined) return found;
    for (const record of records) add(found, readEntry(record));
    after = last.id;
  }
}

function add(found: Outstanding, task: Task | DamagedTask): void {
  const { state, updated } = task;
  const entry = entryOf(task);
  const { concerns } = entry;
  found.total += 1;
  found.updated = Math.max(found.updated ?? 0, updated);
  if (!concerns.includes('damaged')) found.states[state] = (found.states[state] ?? 0) + 1;
  if (concerns.length === 0) return;
  found.tasks.push(entry);
  if (concerns.some((concern) => unsettled.has(concern))) found.unsettled += 1;
  if (concerns.includes('earlier') || concerns.includes('unchecked')) found.unverified += 1;
}

function entryOf(task: Task | DamagedTask): OutstandingTask {
  // A state that this version does not know must not pass for a finished one.
  if (!('damaged' in task) && known.has(task.state)) return describe(task);
  const { id, revision, state } = task;
  return { id, revision, state, concerns: ['damaged'] };
}

function describe(task: Task): OutstandingTask {
  const { active, after, github, id, input, page_pending: page, peers = [], revision, state, workspace } = task;
  const specs = [active, ...peers, workspace, task.bundle?.pending].flatMap((place) => place?.spec ?? []);
  const containers = [...new Set(specs.map((spec) => name(spec)))];
  const entry: OutstandingTask = {
    id,
    revision,
    state,
    concerns: concernsOf(task, containers.length > 0),
    project: input.project,
    title: task.audit_of
      ? input.title + ' (' + task.audit_of.task + '@' + task.audit_of.delivery + ')'
      : input.title,
    backend: input.backend,
    issue: input.issue ?? 0,
  };
  if (github) entry.github = github;
  if (page !== undefined) {
    entry.page = { target: page.target, edition: page.edition };
    if (page.id !== undefined) entry.page.id = page.id;
  }
  if (containers.length > 0) entry.containers = containers;
  if (after !== undefined) entry.after = after;
  return entry;
}

function concernsOf(task: Task, hosted: boolean): Concern[] {
  const { action_at, page_pending, state } = task;
  const concerns: Concern[] = [];
  if (state === 'publishing') concerns.push('pull');
  if (page_pending !== undefined) concerns.push('page');
  const rounds = task.external_review?.rounds ?? [];
  const link = task.repair_pull;
  if (rounds.some((round) => round.publication?.status === 'pending')) concerns.push('review');
  if (link?.confirmed && !link.applied && !link.rejected) concerns.push('append');
  if (task.operation?.step === 'pending') concerns.push('operation');
  if (
    task.service_work?.attempt &&
    (!task.service_work.calls || task.service_work.calls.some((c) => c.method !== 'GET' && c.status === 0))
  )
    concerns.push('service');
  const report = task.jira_report?.status;
  if (report === 'sending' || report === 'unknown') concerns.push('notification');
  if (report === 'deferred' || (!report && task.origin?.ticket?.report && completed(task)))
    concerns.push('notify');
  if (
    rounds.some((round) => round.publication?.status === 'unresolved') ||
    (link?.confirmed && link.rejected && !link.applied) ||
    task.operation?.unresolved
  )
    concerns.push('unchecked');
  // A task that waits can keep the environment of an attempt whose removal has failed.
  if (hosted || occupied.has(state)) concerns.push('environment');
  // The next start also publishes a verified change that waits for nobody.
  if (state === 'queued' || state === 'coordinating' || publishesItself(task)) concerns.push('queued');
  // The start of a publication stays on record, also after a later revision or a cancellation.
  if (action_at !== undefined && state !== 'publishing' && state !== 'published') concerns.push('earlier');
  if (concerns.length === 0 && waiting.has(state) && !task.audit_of) concerns.push('waiting');
  return concerns;
}
