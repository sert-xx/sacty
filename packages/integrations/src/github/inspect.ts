import type { PullRequestStatus } from '@sacty/contracts/task';

import type { Gh } from './gh.js';
import { holdsVersion, identify } from './publish.js';
import type { Release } from './publish.js';
import { pullNumber, readPull } from './pull.js';

export interface PullRequest {
  /** The present commit. With the status `changed`, it is not the published one. */
  head: string;
  status: PullRequestStatus;
  foreign_merge?: true;
  /** Whether GitHub shows it as a draft now. The status does not depend on it. */
  draft: boolean;
}

/**
 * Reads what has become of a published pull request, without writing anything.
 *
 * The version comes first: a pull request with any other one is `changed`, also
 * if it was merged. After a revision, only the child of the commit in
 * `pr_previous` has the version, or that commit itself if the revision brought
 * back its content. A review is not looked at, because only a merge approves.
 */
export async function inspectPull(
  gh: Gh,
  release: Release,
  url: string,
  signal?: AbortSignal,
): Promise<PullRequest> {
  const target = identify(release);
  const { pr_head: published } = release.task;
  const pull = await readPull(gh, target, pullNumber(target.github, url), signal);
  const { head, state, draft, intact } = pull;
  const unchanged =
    intact &&
    (published === undefined || published === head) &&
    (await holdsVersion(gh, target, release.version, head, signal));
  return {
    head,
    status: unchanged ? state : 'changed',
    draft,
    ...(!unchanged && state === 'merged' && { foreign_merge: true as const }),
  };
}
