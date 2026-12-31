import type { Event } from '@sacty/contracts/store';
import { ActionKind, type HistoryEvent, type Task } from '@sacty/contracts/task';

/** The steps of a publication. With `pr_first`, the scheduler stores them as well. */
const publications: ReadonlySet<string> = new Set([
  'publishing',
  'published',
  'publish_failed',
  'publish_unconfirmed',
  'merged',
]);

/** Events that only an operation of a person stores. The scheduler uses none of these kinds. */
const operations: ReadonlySet<string> = new Set([
  ...Object.values(ActionKind),
  'pr_checked',
  'feedback',
  'sharing',
  'knowledge_pr',
  'page_pending',
  'page_verified',
  'page_not_applied',
  'page_unconfirmed',
  'page_released',
]);

/**
 * Tells for each event who stored it. Only the record of the operations names
 * anyone. Neither the creator nor the author of the issue stands in for a
 * person that an earlier record does not name.
 */
export function attribute(
  events: readonly Event[],
  { acts = [], pr_first: first }: Pick<Task, 'acts' | 'pr_first'>,
): HistoryEvent[] {
  const people = new Map(acts.map(({ revision, by }) => [revision, by]));
  return events.map((event) => {
    const by = people.get(event.revision);
    if (by !== undefined) return { ...event, by };
    const personal = operations.has(event.kind) || (first !== true && publications.has(event.kind));
    return personal ? { ...event, by: null } : event;
  });
}
