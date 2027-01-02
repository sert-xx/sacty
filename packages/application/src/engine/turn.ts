import type { Attempt, Pinned, Task } from '@sacty/contracts/task';

import { ApplicationError } from '../errors.js';
import type { Settings } from '../ports.js';
import type { Dependencies } from '../service.js';
import type { Transition } from '../transitions.js';

/** What the stages of the engine need together. Each function asks only for its own part. */
export type EngineDependencies = Pick<
  Dependencies,
  | 'tasks'
  | 'store'
  | 'wiki'
  | 'jira'
  | 'operate'
  | 'pages'
  | 'settings'
  | 'secrets'
  | 'images'
  | 'execution'
  | 'diff'
  | 'statedVersions'
  | 'now'
>;

/** Everything that one step has confirmed before it advances or accepts an attempt. */
export interface Turn {
  /** Never changed. `active` is the attempt of this turn and `peers` are the others. */
  readonly task: Task;
  /** With the image that really runs. Without an environment, it differs from the stored reference. */
  readonly pinned: Pinned;
  /** The settings in force, which still permit the pinned ones. */
  readonly settings: Settings;
  /** The number of attempts that this step may add. */
  readonly slots: number;
}

/**
 * The result of a turn. Without a transition, nothing is stored. `spare` is a
 * hint that the task could use free slots for early observations.
 */
export type Outcome = Transition | 'waiting' | 'spare';

/** The attempt of a turn. A running task without one has lost its state. */
export function activeAttempt({ active }: Task): Attempt {
  if (active === undefined) throw new ApplicationError('snapshot');
  return active;
}
