import type {
  PullAddress,
  PullSnapshot,
  RepositoryHealth,
  ReviewDelivery,
  ReviewMessage,
  PullRevision,
} from '@sacty/contracts/reviews';
import type { Publisher } from '@sacty/contracts/backend';
import type { ProviderName } from '@sacty/contracts/config';
import type { DecisionRecord } from '@sacty/contracts/policy';
import { StoreError } from '@sacty/contracts/store';
import type { Issue, PinnedProject, PullFeed, PullRequestStatus, Task, Version } from '@sacty/contracts/task';

import { ApplicationError } from '../errors.js';

/** The decision that currently applies, for the readers of a pull request. */
export interface Ruling {
  record: DecisionRecord;
  /** The number of problems that were adopted and later withdrawn. */
  withdrawals: number;
  /** The outcome of a comparison in one sentence. Never the input or a measured value. */
  comparison?: string;
}

/**
 * A change that was confirmed against its evidence. A person has approved it,
 * except with `pr_first`, where the merge of its pull request is the approval.
 */
export interface Release {
  /** Already stored in the publishing state. An inspection takes it in a later state as well. */
  task: Task;
  project: PinnedProject;
  version: Version;
  /** Required if an orchestrator decides. */
  ruling?: Ruling;
  /**
   * The provider of the agent that wrote the change. The commit names it, so an
   * inspection takes the same one as the publication.
   */
  author?: ProviderName;
  /** Required for a publication if the runtime fetched the source. Whoever only reads has none. */
  publisher?: Publisher;
  /**
   * Repositories as owner/name that must not receive this version as a new draft,
   * also not under another name. It would change the settings of a project there.
   */
  reserved?: readonly string[];
}

export interface ReviewGateway {
  append(release: Release, signal?: AbortSignal): Promise<string>;
  findAppend(release: Release, signal?: AbortSignal): Promise<string | undefined>;
  diagnose(github: string, signal?: AbortSignal): Promise<RepositoryHealth>;
  revision(address: PullAddress, signal?: AbortSignal): Promise<PullRevision>;
  snapshot(
    address: PullAddress,
    paths: readonly string[] | undefined,
    ignore: readonly string[],
    signal?: AbortSignal,
  ): Promise<PullSnapshot>;
  actor(github: string, signal?: AbortSignal): Promise<string>;
  /** Only COMMENT. No permission to commit, approve or request changes. */
  comment(address: PullRevision, message: ReviewMessage, signal?: AbortSignal): Promise<void>;
  findComment(
    address: PullRevision,
    message: ReviewMessage,
    actor: string,
    signal?: AbortSignal,
  ): Promise<ReviewDelivery | undefined>;
}

export interface GitHub {
  reviews?: ReviewGateway;
  feed?: import('./automation.js').Feed;
  /** Reads an open issue. Its author is not the person who makes the request. */
  issue(repository: string, number: number, signal?: AbortSignal): Promise<Issue>;
  /**
   * Returns the address of the draft. Repeat it to reconcile an uncertain
   * outcome. See `publicationFailure` for what a rejection proves.
   *
   * With `pr_first`, a repetition also returns the address of a pull request that
   * people have marked as ready, closed or merged by now, if it still has this
   * version. Only an inspection tells its state.
   */
  publish(release: Release, signal?: AbortSignal): Promise<string>;
  /**
   * Finds what an earlier `publish` with `pr_first` has left, for a task that may not
   * be published any more. It writes nothing and needs no publisher. It returns the
   * address under the same conditions as a repetition of `publish` and rejects with
   * the same codes.
   *
   * Undefined if GitHub does not have this version. An earlier call that is still
   * running can add it afterwards.
   */
  findPullRequest?(release: Release, signal?: AbortSignal): Promise<string | undefined>;
  /**
   * Reads what has become of the pull request at an address that `publish` has
   * returned. It writes nothing, and the branch may be gone after a merge.
   *
   * `open`, `closed` and `merged` only stand for a pull request that still has the
   * published version and, if the task has one, the commit in `pr_head`. Any other
   * is `changed`, also after a merge. An approving review changes nothing. It
   * rejects if GitHub gives no clear answer, which says nothing about the state.
   *
   * `head` is the present commit. With `changed`, it is not the published one.
   *
   * `draft` tells whether GitHub shows it as a draft now. The status does not depend
   * on it, because a merge approves either way. Only a draft can take a revision.
   */
  inspectPullRequest?(
    release: Release,
    url: string,
    signal?: AbortSignal,
  ): Promise<{ head: string; status: PullRequestStatus; foreign_merge?: true; draft: boolean }>;
  /**
   * Reads the posts and the checks of the pull request that the task has published.
   * It writes nothing to GitHub or to the task. An earlier connection lacks it,
   * which is not the same as a pull request without posts.
   *
   * It returns every post it can read, also those of an earlier reading, and
   * leaves it to the caller to recognize them. If posts or checks are missing, the
   * feed says so. It rejects if GitHub does not clearly tell the head and the
   * status, which says nothing about either.
   */
  readPullFeed?(task: Task, signal?: AbortSignal): Promise<PullFeed>;
}

/**
 * What a failed publication proves.
 *
 * - `blocked`: this version cannot be published as it is, whatever happened before.
 *   A repetition writes nothing either, also if a pull request exists.
 * - `overtaken`: people have merged the pull request with exactly the version before
 *   this revision. It can never take this one, whatever an earlier call still does.
 * - `refused`: this call has created no draft and has seen none on GitHub. An
 *   earlier call that is still running can create one afterwards.
 * - `unwritten`: this call has written nothing. It could not tell whether an
 *   earlier draft exists.
 * - `unknown`: a draft may exist or can still appear.
 */
export type PublicationFailure = 'blocked' | 'overtaken' | 'refused' | 'unwritten' | 'unknown';

/** The codes with which the adapter states a definite outcome. */
const failures: ReadonlyMap<unknown, PublicationFailure> = new Map<unknown, PublicationFailure>([
  ['not_ready', 'blocked'],
  ['target', 'blocked'],
  ['publisher', 'blocked'],
  ['collision', 'blocked'],
  ['changed', 'blocked'],
  ['previous_merged', 'overtaken'],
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
