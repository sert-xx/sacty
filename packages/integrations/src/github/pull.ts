import { githubSite } from '@sacty/contracts/github';
import type { Publication } from '@sacty/contracts/backend';
import type { PullRequestStatus } from '@sacty/contracts/task';

import { GitHubError } from './error.js';
import { callApi, fields, repoRoute } from './gh.js';
import type { Gh } from './gh.js';
import { readSha, sameUrl } from './repository.js';

/** The branch of a task. Every publisher has to use exactly this name. */
export function headBranch({ id, issue }: Pick<Publication, 'id' | 'issue'>): string {
  return `feat/issue-${issue}-sacty-${id.slice(0, 16)}`;
}

export function pullUrl(github: string, number: number): string {
  return `${githubSite(github).url}/pull/${number}`;
}

/** Rejects anything but the address of a pull request in this repository. */
export function pullNumber(github: string, url: string): number {
  const number = Number(/\/pull\/([1-9][0-9]*)$/.exec(url)?.[1]);
  if (!Number.isSafeInteger(number) || !sameUrl(url, pullUrl(github, number))) {
    throw new GitHubError('target');
  }
  return number;
}

/** A pull request as GitHub shows it now. Its commit still has to be verified. */
export interface Pull {
  /** GitHub keeps the last commit, so the branch may be gone after a merge. */
  head: string;
  state: Exclude<PullRequestStatus, 'changed'>;
  draft: boolean;
  /** Whether it still leads from the branch of the task to the base of the task. */
  intact: boolean;
  /** The fields of the repository that receives it. */
  repository: unknown;
}

export async function readPull(
  gh: Gh,
  target: Pick<Publication, 'id' | 'issue' | 'github' | 'branch'>,
  number: number,
  signal?: AbortSignal,
): Promise<Pull> {
  const { github, branch } = target;
  const url = pullUrl(github, number);
  const pull = fields(await callApi(gh, repoRoute(github, `/pulls/${number}`), signal));
  if (pull.number !== number || typeof pull.html_url !== 'string') throw new GitHubError('unavailable');
  // GitHub leads a former name to the renamed or transferred repository.
  if (!sameUrl(pull.html_url, url)) throw new GitHubError('renamed', url);
  const from = fields(pull.head);
  const into = fields(pull.base);
  return {
    head: readSha(from.sha),
    state: stateOf(pull),
    draft: pull.draft === true,
    intact:
      into.ref === branch &&
      from.ref === headBranch(target) &&
      // Anyone can use the same branch name in a fork. The fork is null after it was deleted.
      from.repo !== null &&
      sameUrl(fields(from.repo).html_url, githubSite(github).url),
    repository: into.repo,
  };
}

/** GitHub calls a merged pull request closed as well. */
function stateOf({ state, merged }: Record<string, unknown>): Pull['state'] {
  if (state === 'open' && merged === false) return 'open';
  if (state === 'closed' && typeof merged === 'boolean') return merged ? 'merged' : 'closed';
  throw new GitHubError('unavailable');
}
