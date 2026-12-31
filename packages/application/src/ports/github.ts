import type { Publisher } from '@sacty/contracts/backend';
import type { ProviderName } from '@sacty/contracts/config';
import type { DecisionRecord } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Issue, PinnedProject, Task, Version } from '@sacty/contracts/task';

import { ApplicationError } from '../errors.js';

/** The decision that currently applies, for the readers of a pull request. */
export interface Ruling {
  record: DecisionRecord;
  /** The number of problems that were adopted and later withdrawn. */
  withdrawals: number;
  /** The outcome of a comparison in one sentence. Never the input or a measured value. */
  comparison?: string;
}

/** A change that a person approved and that was confirmed against its evidence. */
export interface Release {
  /** Already stored in the publishing state. */
  task: Task;
  project: PinnedProject;
  version: Version;
  /** Required if an orchestrator decides. */
  ruling?: Ruling;
  /** The provider of the agent that wrote the change. */
  author?: ProviderName;
  /** Required if the runtime fetched the source. */
  publisher?: Publisher;
  /**
   * Repositories as owner/name that must not receive this version as a new draft,
   * also not under another name. It would change the settings of a project there.
   */
  reserved?: readonly string[];
}

export interface GitHub {
  /** Reads an open issue. Its author is not the person who makes the request. */
  issue(repository: string, number: number, signal?: AbortSignal): Promise<Issue>;
  /**
   * Returns the address of the draft. Repeat it to reconcile an uncertain
   * outcome. See `publicationFailure` for what a rejection proves.
   */
  publish(release: Release, signal?: AbortSignal): Promise<string>;
}

/**
 * What a failed publication proves.
 *
 * - `blocked`: this version cannot be published as it is, whatever happened before.
 *   A repetition writes nothing either, also if a pull request exists.
 * - `refused`: this call has created no draft and has seen none on GitHub. An
 *   earlier call that is still running can create one afterwards.
 * - `unwritten`: this call has written nothing. It could not tell whether an
 *   earlier draft exists.
 * - `unknown`: a draft may exist or can still appear.
 */
export type PublicationFailure = 'blocked' | 'refused' | 'unwritten' | 'unknown';

/** The codes with which the adapter states a definite outcome. */
const failures: ReadonlyMap<unknown, PublicationFailure> = new Map<unknown, PublicationFailure>([
  ['not_ready', 'blocked'],
  ['target', 'blocked'],
  ['publisher', 'blocked'],
  ['collision', 'blocked'],
  ['changed', 'blocked'],
  // An earlier call may have checked the base before it moved.
  ['base_moved', 'refused'],
  // It may also have looked before the repository was registered or renamed.
  ['settings', 'refused'],
  ['renamed', 'refused'],
  ['refused', 'refused'],
  ['unwritten', 'unwritten'],
]);

/** Everything that the adapter does not rule out counts as unknown. */
export function publicationFailure(error: unknown): PublicationFailure {
  // The same words have another meaning in the store and in the application.
  if (error instanceof StoreError || error instanceof ApplicationError) return 'unknown';
  if (!(error instanceof Error) || !('code' in error)) return 'unknown';
  return failures.get(error.code) ?? 'unknown';
}
