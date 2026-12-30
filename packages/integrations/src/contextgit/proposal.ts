import { fields, items, objectId, sameName } from './api.js';
import type { Fields, GitHubApi } from './api.js';
import { ContextGitError, expecting } from './error.js';
import { readCommit, resolveRef } from './github.js';
import type { ContextUpdate, SavedUpdate } from './repository.js';

export interface Proposal extends ContextUpdate {
  repository: string;
  /** The branch that receives the change after a review. */
  target: string;
  /** The new branch. It is derived from the content, so a retry finds it again. */
  branch: string;
  body: string;
  /**
   * Rejects if the material may no longer be shared. The approval and GitHub
   * cannot be updated together, so it is asked again before every visible step.
   */
  permit?: (() => Promise<void>) | undefined;
}

/**
 * Creates a draft pull request with one commit. The objects are created before
 * the branch, and an existing branch is only used if it has the same content.
 */
export async function propose(api: GitHubApi, proposal: Proposal, signal?: AbortSignal): Promise<SavedUpdate> {
  const { repository, ref, base, branch, permit } = proposal;
  if (branch === proposal.target) throw new ContextGitError('policy');

  const verify = async (): Promise<void> => {
    const latest = await expecting('conflict', () => resolveRef(api, repository, ref, signal));
    if (latest !== base) throw new ContextGitError('conflict');
    await permit?.();
  };

  const parent = await expecting('read', () => readCommit(api, repository, base, signal));
  if (permit !== undefined) await verify();
  const created = await expecting('write', () => createCommit(api, proposal, parent.tree, signal));
  await verify();
  const commit = await createBranch(api, proposal, created, signal);
  if (permit !== undefined) {
    try {
      await verify();
    } catch (cause) {
      throw new ContextGitError('interrupted', { place: branch, cause });
    }
  }
  const url = await expecting('write', () => createPullRequest(api, proposal, commit, signal));
  return { commit, url };
}

interface CreatedCommit {
  tree: string;
  commit: string;
}

async function createCommit(
  api: GitHubApi,
  { repository, base, path, text, title }: Proposal,
  baseTree: string,
  signal: AbortSignal | undefined,
): Promise<CreatedCommit> {
  const create = async (kind: string, payload: object): Promise<string> =>
    objectId(fields(await api(`repos/${repository}/git/${kind}`, signal, payload)).sha);
  const file = { path, mode: '100644', type: 'blob', content: text };
  const tree = await create('trees', { base_tree: baseTree, tree: [file] });
  if (tree === baseTree) throw new ContextGitError('write');
  return { tree, commit: await create('commits', { tree, parents: [base], message: title }) };
}

/** Returns the commit of the branch, which can be from an earlier attempt. */
async function createBranch(
  api: GitHubApi,
  { repository, base, branch }: Proposal,
  { tree, commit }: CreatedCommit,
  signal: AbortSignal | undefined,
): Promise<string> {
  const ref = `refs/heads/${branch}`;
  // The reply can be lost, so only the branch itself tells whether it was created.
  await api(`repos/${repository}/git/refs`, signal, { ref, sha: commit }).catch(() => undefined);
  const head = await expecting('write', () => resolveRef(api, repository, ref, signal));
  const found = await expecting('write', () => readCommit(api, repository, head, signal));
  if (found.tree !== tree || found.parents.length !== 1 || found.parents[0] !== base) {
    throw new ContextGitError('conflict');
  }
  return head;
}

async function createPullRequest(
  api: GitHubApi,
  proposal: Proposal,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { repository, target, branch, title, body } = proposal;
  const path = `repos/${repository}/pulls`;
  // As with the branch, only a separate lookup is trusted.
  await api(path, signal, { title, head: branch, base: target, body, draft: true }).catch(() => undefined);
  const owner = repository.split('/')[0];
  const query = `state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`;
  for (const pull of items(await api(`${path}?${query}`, signal))) {
    const url = `https://github.com/${repository}/pull/${String(pull.number)}`;
    if (sameName(pull.html_url, url) && matches(pull, proposal, commit)) return url;
  }
  throw new ContextGitError('write');
}

function matches(pull: Fields, { repository, target, branch }: Proposal, commit: string): boolean {
  const head = fields(pull.head);
  return (
    pull.state === 'open' &&
    pull.draft === true &&
    fields(pull.base).ref === target &&
    head.ref === branch &&
    head.sha === commit &&
    // Null for a fork that has been deleted.
    head.repo !== null &&
    sameName(fields(head.repo).full_name, repository)
  );
}
