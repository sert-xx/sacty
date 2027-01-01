import type { Stage } from '@sacty/contracts/policy';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type { Action, Task } from '@sacty/contracts/task';

/** An action that the displayed task offers. */
export interface Operation {
  /** The task as the person has seen it. */
  readonly task: Task;
  /** The copy that is saved afterwards. Only this one may be changed. */
  readonly next: Task;
  readonly action: Action;
}

/** What is stored together with the new state. */
export interface Outcome {
  /** The kind of the event, if it says more than the action. */
  kind?: string;
  detail: string;
  objects?: StoredObject[];
}

type OptionalField = { [Name in keyof Task]-?: undefined extends Task[Name] ? Name : never }[keyof Task];

/** Removes fields, so that no later step mistakes them for current evidence or a pending request. */
export function clear(next: Task, ...names: OptionalField[]): void {
  for (const name of names) delete next[name];
}

/** Hands the task back to the scheduler. A decision of a person renews the automatic retries. */
export function enqueue(next: Task, stage: Stage = next.stage): void {
  next.state = 'queued';
  next.stage = stage;
  next.retries = 0;
  clear(next, 'problem');
  renew(next);
}

/**
 * Lets a provider that was unavailable be tried again, because a person has seen
 * the task since then. What the scheduler does on its own must never call this.
 */
export function renew(next: Task): void {
  // Without records, the task never changes its provider.
  if (next.attempts !== undefined) next.renewed = next.revision + 1;
}
