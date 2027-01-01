import type { Destination, Origin, Rule, Schedule } from '@sacty/contracts/automation';
import type { Creator, NewInput, Task } from '@sacty/contracts/task';
import { digest } from '@sacty/contracts/digest';
import { validateNewInput } from '@sacty/domain/input';
import { ApplicationError, checkInput } from '../errors.js';
import type { Dependencies } from '../service.js';
import { openRequest, issueRepository, type Opened } from '../intake/open.js';
import { prepareTask } from '../intake/prepare.js';
import { issueKey } from '../tasks.js';
import { assertActive } from './registry.js';
import { identified } from '../person.js';

export function controller(rule: Rule): Creator {
  return {
    source: 'automation',
    id: rule.id,
    name: rule.subscription.kind === 'schedule' ? '定期実行' : '自動受付',
  };
}
export function destination({ project, target, backend }: Destination): Destination {
  return { project, target, backend };
}
export function scheduleRequest(rule: Schedule): NewInput {
  const { title, request, mode } = rule;
  return { ...destination(rule), title, request, mode };
}
export function completed(task: Task): boolean {
  return (
    task.state === 'delivered' ||
    (task.state === 'approved' && !task.github && !task.problem) ||
    (task.state === 'published' &&
      (task.pr_status === 'merged' || (task.pr_first !== true && task.pr_status !== 'closed')))
  );
}
export function finished(task: Task): boolean {
  return (
    completed(task) || task.state === 'canceled' || (task.state === 'published' && task.pr_status === 'closed')
  );
}
export function successor(key: string, canceled?: string): string {
  return canceled ? key + '/after/' + canceled : key;
}
export async function latest(deps: Dependencies, key: string): Promise<Task | undefined> {
  let record = await deps.tasks.find(key);
  while (record?.task.state === 'canceled') {
    const next = await deps.tasks.find(successor(key, record.task.id));
    if (!next) break;
    record = next;
  }
  return record?.task;
}
export function sameTarget(task: Task, input: Destination): Task {
  if (task.input.project !== input.project || (input.target && task.input.target !== input.target))
    throw new ApplicationError('conflict', '別のプロジェクトまたは対象で受付済みです');
  return task;
}
export function binding({ place, input }: Opened, registration: string | undefined): string {
  const { project, registered } = place;
  return digest([
    registration ?? '',
    project.github ?? project.path ?? '',
    project.branch ?? '',
    registered?.definition.definition.targets[input.target ?? '']?.repository ?? '',
  ]);
}
/** External text is never a grant to implement. Bind a task by source, independently of the polling process. */
export async function accept(
  deps: Dependencies,
  key: string,
  request: NewInput,
  origin: Origin,
  creator: Creator,
  signal?: AbortSignal,
  expected?: string,
  activeRule?: Rule,
): Promise<Task> {
  const existing = await deps.tasks.find(key);
  if (existing) return sameTarget(existing.task, request);
  const input = checkInput(() => validateNewInput(request));
  if (!input.mode || !['plan', 'ask', 'research', 'epic', 'inspect'].includes(input.mode))
    throw new ApplicationError('invalid');
  const settings = await deps.settings(signal);
  const opened = await openRequest(deps, settings.config, input, signal);
  if (
    expected &&
    (origin.kind === 'schedule'
      ? binding(opened, settings.config.registrations?.[input.project]) !== expected
      : issueRepository(opened.place.project).toLowerCase() !== expected.toLowerCase())
  )
    throw new ApplicationError('scope', '取り込み先の登録が変更されました');
  const { task, change } = await prepareTask(
    deps,
    settings,
    { ...opened, creator: identified(creator) },
    signal,
  );
  task.origin = origin;
  if (activeRule) await assertActive(deps, activeRule);
  signal?.throwIfAborted();
  const created = await deps.tasks.create({ key, input_hash: digest(key) }, task, change);
  return sameTarget(created.task, input);
}
export async function fromIssue(
  deps: Dependencies,
  where: Destination,
  github: string,
  number: number,
  by: Creator,
  origin: Origin,
  signal?: AbortSignal,
  retry?: string,
  activeRule?: Rule,
): Promise<Task> {
  const key = issueKey(github, number);
  const previous = await latest(deps, key);
  if (previous && previous.id !== retry) return sameTarget(previous, where);
  if (
    retry &&
    (!previous ||
      previous.state !== 'canceled' ||
      previous.action_at !== undefined ||
      previous.published_url ||
      previous.pr_previous)
  )
    throw new ApplicationError(
      'conflict',
      '公開した可能性があります。以前の依頼と PR を照合してください。自動では再開しません',
    );
  return accept(
    deps,
    issueKey(github, number, retry),
    { ...where, issue: number, mode: 'plan' },
    origin,
    by,
    signal,
    github,
    activeRule,
  );
}
export async function retryIssue(
  deps: Dependencies,
  id: string,
  revision: number,
  by: Creator,
  signal?: AbortSignal,
) {
  const { task } = await deps.tasks.get(id);
  if (task.revision !== revision || task.state !== 'canceled' || !task.github || !task.input.issue)
    throw new ApplicationError('conflict');
  return fromIssue(
    deps,
    destination(task.input),
    task.github,
    task.input.issue,
    by,
    { kind: 'github' },
    signal,
    id,
  );
}
