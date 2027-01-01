import { namePattern } from '@sacty/contracts/config';
import type { Recollection, State, Task } from '@sacty/contracts/task';
import { amendmentRevision } from '@sacty/domain/policy';
import { lookup } from '@sacty/domain/policy/shape';
import { orchestrated, withdrawn } from '@sacty/domain/task';

import { ApplicationError } from './errors.js';
import { fixedContext } from './fixed-context.js';
import { checkSources } from './outputs.js';
import { confirmWithoutAgents } from './permission.js';
import type { Settings } from './ports.js';
import type { Dependencies } from './service.js';

/** Nothing changes the task in these states until a person acts. */
const settled: ReadonlySet<State> = new Set([
  'paused',
  'blocked',
  'proposal',
  'ready',
  'approved',
  'published',
  'delivered',
]);

/**
 * The exact words of the person behind a record, if they can become a shared
 * decision. A question can come from a model, and the earlier half of an
 * amendment no longer applies, so neither is ever part of the result. Confirm
 * the sources of the task with `confirmShareable` as well.
 */
export function decisionText(task: Task, entry: Recollection): string {
  const text = personalText(task, entry);
  if (text === undefined || text.trim() === '') {
    throw new ApplicationError('invalid', '共有できる回答・補足か、現在も有効な条件の訂正を選んでください');
  }
  const { active, peers = [], page_pending, state } = task;
  const working = active !== undefined || peers.length > 0 || page_pending !== undefined;
  if (working || !settled.has(state) || !orchestrated(task)) throw new ApplicationError('action');

  // What a person wrote about an inspection can repeat its findings.
  const { inspecting, internal_mode, private_through = 0, outputs = [], input } = task;
  const internal = inspecting === true || internal_mode !== undefined || private_through !== 0;
  const stopped = outputs.some((output) => output.withdrawn === true);
  // The name of the project becomes a directory of the repository.
  if (internal || stopped || !namePattern.test(input.project)) throw new ApplicationError('sharing');
  return text;
}

function personalText(task: Task, { kind, ref, revision = 0, past }: Recollection): string | undefined {
  if (past === true || revision < 1 || revision > task.revision || withdrawn(task, ref)) return undefined;
  if (kind === 'answer') {
    const answer = lookup(task.answers ?? {}, ref.replace(/^answer-/, ''));
    return answer?.revision === revision ? answer.answer : undefined;
  }
  if (kind !== 'amend') return undefined;
  return task.amendments?.find((amendment) => amendment.revision === revision)?.after;
}

/**
 * Confirms that text from this task may leave its project now. Nothing behind
 * it may be stopped, internal or out of the permitted scope. Returns the
 * settings that permit it. Use them for the step that follows.
 */
export async function confirmShareable(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  task: Task,
  signal?: AbortSignal,
): Promise<Settings> {
  const { pinned } = await fixedContext(deps.tasks, task);
  const settings = await confirmWithoutAgents(deps, task, pinned, signal);
  const { internal } = await checkSources({ tasks: deps.tasks, settings: async () => settings }, task, signal);
  const { inspections = [] } = pinned.project;
  if (internal || inspections.length > 0) throw new ApplicationError('sharing');
  return settings;
}

/**
 * Tells the person that they changed their mind after proposing a decision. It
 * does not claim that the proposal is still open, or that it is now wrong.
 */
export function decisionNotice({ knowledge_prs = [], amendments, answers = {} }: Task): string | undefined {
  const revisions = Object.values(answers).map(({ revision = 0 }) => revision);
  const latest = Math.max(amendmentRevision(amendments), ...revisions);
  if (!knowledge_prs.some(({ ref, revision }) => ref !== undefined && revision < latest)) return undefined;
  return '決定の提案後に回答または条件が追加・訂正されています。今回だけの例外か、Git の提案や合意も更新するか確認してください。';
}
