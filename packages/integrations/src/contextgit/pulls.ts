import { githubSite } from '@sacty/contracts/github';
import type { PullState } from '@sacty/contracts/task';

import { fields, items, objectId, sameName, text } from './api.js';
import type { Fields, GitHubApi } from './api.js';
import { ContextGitError, expecting } from './error.js';

/** Where a proposal goes. Both branches are in the repository itself, never in a fork. */
export interface Destination {
  /** The repository identifier including the host for Enterprise Server. */
  repository: string;
  /** The branch that receives the change after a review. */
  target: string;
  /** The branch of the proposal. */
  branch: string;
}

export interface ProposedPull {
  url: string;
  state: PullState;
  branch: string;
  target: string;
  /** The latest commit of its branch. It still has to be compared with the proposal. */
  commit: string;
}

/**
 * Finds the pull request of a proposal, also after it was merged or closed. A
 * person can have opened another one from the same branch, so an open one counts first.
 */
export async function findPull(
  api: GitHubApi,
  { repository, target, branch }: Destination,
  signal?: AbortSignal,
): Promise<ProposedPull | undefined> {
  const owner = githubSite(repository).name.split('/')[0];
  const query = `head=${encodeURIComponent(`${owner}:${branch}`)}`;
  const pulls = (await readPulls(api, repository, query, signal)).filter((pull) => pull.branch === branch);
  const own = pulls.filter((pull) => pull.target === target);
  for (const state of ['open', 'merged', 'closed']) {
    const pull = own.find((candidate) => candidate.state === state);
    if (pull !== undefined) return pull;
  }
  if (pulls.length > 0) throw new ContextGitError('changed', { place: pulls[0].url });
  return undefined;
}

/** The latest pull requests from the branches that start with the prefix. Only for display. */
export async function listPulls(
  api: GitHubApi,
  { repository, target, prefix }: Omit<Destination, 'branch'> & { prefix: string },
  signal?: AbortSignal,
): Promise<ProposedPull[]> {
  const query = `per_page=100&base=${encodeURIComponent(target)}`;
  const pulls = await readPulls(api, repository, query, signal);
  return pulls.filter(({ branch }) => branch.startsWith(prefix));
}

async function readPulls(
  api: GitHubApi,
  repository: string,
  query: string,
  signal: AbortSignal | undefined,
): Promise<ProposedPull[]> {
  const path = `repos/${repository}/pulls?state=all&${query}`;
  const found = items(await expecting('read', () => api(path, signal)));
  return found.filter(isOwn).map((pull) => parsePull(pull, repository));
}

/** Anyone can use the same branch name in a fork. The fork is null after it was deleted. */
function isOwn(pull: Fields): boolean {
  const { repo } = fields(pull.head);
  const home = text(fields(fields(pull.base).repo).full_name);
  return repo !== null && sameName(fields(repo).full_name, home);
}

function parsePull(pull: Fields, repository: string): ProposedPull {
  const url = `${githubSite(repository).url}/pull/${String(pull.number)}`;
  // A renamed or transferred repository answers with another address.
  if (!sameName(pull.html_url, url)) throw new ContextGitError('read');
  const head = fields(pull.head);
  return {
    url,
    state: parseState(pull),
    branch: text(head.ref),
    target: text(fields(pull.base).ref),
    commit: objectId(head.sha),
  };
}

function parseState({ state, merged_at: merged }: Fields): PullState {
  if (state === 'open') return 'open';
  if (state !== 'closed') throw new ContextGitError('read');
  return typeof merged === 'string' ? 'merged' : 'closed';
}
