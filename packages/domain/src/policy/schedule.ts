import type { Order, Schedule, Stage } from '@sacty/contracts/policy';

import { integer, list, shape, text } from './shape.js';
import { codePoints, short } from './text.js';

const isSchedule = shape<Schedule>({ reason: text, groups: list(list(text)) }, {});
const isOrder = shape<Order>({ trigger: text }, { completed: text, schedule: isSchedule, group: integer });

function scheduleProblem(value: unknown): string | undefined {
  if (!isSchedule(value) || !short(value.reason, 240) || value.groups.length > 3) {
    return '残作業の順序と短い理由が必要です';
  }
  if (value.groups.some((group) => group.length < 1 || group.length > 3)) {
    return '同時に進められる担当を指定してください';
  }
  const directions = value.groups.flat();
  const distinct = new Set(directions.map((direction) => direction.trim()));
  if (distinct.size !== directions.length || !directions.every((direction) => short(direction, 140))) {
    return '分担は重複を避け、担当ごとに140文字以内で示してください';
  }
  if (codePoints([value.reason, ...directions].join('')) > 800) {
    return '作業の順序と理由を800文字以内にまとめてください';
  }
  return undefined;
}

/**
 * A schedule can alter the order of work, never the approved brief. Without
 * groups, the dependency cannot be resolved without input from a person.
 */
export function validateSchedule(value: unknown): asserts value is Schedule {
  const problem = scheduleProblem(value);
  if (problem !== undefined) throw new Error(problem);
}

/** The work of the current group. Empty if the order does not assign any. */
export function assignments(order: Order | undefined): string[] {
  const group = order?.group ?? 0;
  if (group < 1 || scheduleProblem(order?.schedule) !== undefined) return [];
  return order?.schedule?.groups.at(group - 1) ?? [];
}

/** `part` is the one-based assignment of a worker, or zero. */
export function validOrder(order: unknown, stage: Stage, part = 0): boolean {
  if (order === undefined) return stage !== 'replan';
  if (!isOrder(order) || !short(order.trigger, 1200)) return false;
  const { completed = '', group = 0, schedule } = order;
  if (completed !== '' && !short(completed, 600)) return false;
  if (stage === 'replan') return schedule === undefined && group === 0 && part === 0;
  return stage === 'implement' && part >= 1 && part <= assignments(order).length;
}
