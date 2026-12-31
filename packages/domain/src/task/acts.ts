import type { Event } from '@sacty/contracts/store';
import { ActionKind, type HistoryEvent, type Task } from '@sacty/contracts/task';

/** Events that only an operation of a person stores. The scheduler uses none of these kinds. */
const operations: ReadonlySet<string> = new Set([
  ...Object.values(ActionKind),
  'publishing',
  'published',
  'publish_failed',
  'publish_unconfirmed',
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
export function attribute(events: readonly Event[], { acts = [] }: Pick<Task, 'acts'>): HistoryEvent[] {
  const people = new Map(acts.map(({ revision, by }) => [revision, by]));
  return events.map((event) => {
    const by = people.get(event.revision);
    if (by !== undefined) return { ...event, by };
    return operations.has(event.kind) ? { ...event, by: null } : event;
  });
}
