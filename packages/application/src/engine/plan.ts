import type { Result } from '@sacty/contracts/job';
import type { ScheduleRecord } from '@sacty/contracts/task';
import { validateBrief, validateSchedule, validOrder } from '@sacty/domain/policy';
import { orchestrated } from '@sacty/domain/task';

import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';
import { activeAttempt, type Turn } from './turn.js';

/** Keeps a proposal. It authorizes nothing until a person approves it. */
export async function acceptPlan(_deps: unknown, { task }: Turn, { brief }: Result): Promise<Transition> {
  const { spec } = activeAttempt(task);
  const adopted = checkInput(() => {
    validateBrief(brief, task.input.criteria);
    return brief;
  });
  if (adopted.parallel === true && !orchestrated(task)) {
    throw new ApplicationError('invalid', 'この進め方では分担を提案できません');
  }
  const next = structuredClone(task);
  next.brief = adopted;
  // The basis belonged to an earlier proposal.
  delete next.proposal_evidence;
  next.retries = 0;
  const event = { kind: 'proposal', detail: adopted.goal };
  return finish(next, 'proposal', event, [evidence(`proposal/${spec.id}`, adopted)]);
}

/**
 * Orders the remaining work. The approved proposal and the criteria stay as
 * they are. Without a possible order, a person has to choose.
 */
export async function acceptSchedule(
  { tasks }: Pick<Dependencies, 'tasks'>,
  { task }: Turn,
  { schedule }: Result,
): Promise<Transition> {
  const { work_order: order, merge, parts = [] } = task;
  const { spec } = activeAttempt(task);
  if (!orchestrated(task) || order === undefined || !validOrder(order, 'replan') || parts.length > 0) {
    throw new ApplicationError('snapshot');
  }
  const adopted = checkInput(() => {
    validateSchedule(schedule);
    return schedule;
  });
  // The order was made for exactly this draft.
  if (merge !== undefined) await tasks.confirm(task, `merge/${merge.id}`, merge.digest);

  const record: ScheduleRecord = {
    id: spec.id,
    revision: task.revision + 1,
    trigger: order.trigger,
    ...(merge?.digest !== undefined && { draft: merge.digest }),
    schedule: adopted,
  };
  const next = structuredClone(task);
  next.schedules = [...(task.schedules ?? []), record];
  next.retries = 0;
  next.stage = 'implement';
  const objects = [evidence(`schedule/${record.id}`, record)];
  const [first] = adopted.groups;
  if (first === undefined) {
    delete next.work_order;
    next.problem = { code: 'planning_question', message: adopted.reason };
    return finish(next, 'blocked', { kind: 'planning_question', detail: adopted.reason }, objects);
  }
  next.work_order = { ...order, schedule: adopted, group: 1 };
  next.parts = first.map(() => ({}));
  return finish(next, 'queued', { kind: 'scheduled', detail: adopted.reason }, objects);
}
