import { githubSite } from '@sacty/contracts/github';
import { fields, objectId, sameName } from './api.js';
import type { GitHubApi } from './api.js';
import { ContextGitError, expecting } from './error.js';
import { findBranch, readCommit } from './github.js';
import type { CommitObject } from './github.js';
import { findPull } from './pulls.js';
import type { Destination, ProposedPull } from './pulls.js';

export interface FileChange {
  /** From the root of the repository. */
  path: string;
  /** Null deletes the file. */
  text: string | null;
}

/** The branch is derived from the confirmed content, so a retry finds it again. */
export interface Proposal extends Destination {
  /** The commit that a person has seen. All files change on top of it. */
  base: string;
  files: readonly FileChange[];
  /** Of the commit and of the pull request. */
  title: string;
  body: string;
  /** The target also has to be the default branch, because nothing else would be read later. */
  onlyDefault?: boolean;
  /**
   * Rejects if the material may no longer be shared. The approval and GitHub
   * cannot be updated together, so it is asked again before every visible step.
   */
  permit?: (() => Promise<void>) | undefined;
}

export interface EarlierPull extends ProposedPull {
  /** The commit that it was created from. The target can have moved since. */
  base: string;
}

/**
 * Creates a draft pull request with one commit for all files. A repeated call
 * returns the existing pull request in its current state, even if it was merged
 * or closed. Nothing that exists is replaced, and it only counts with the same content.
 */
export async function propose(api: GitHubApi, proposal: Proposal, signal?: AbortSignal): Promise<ProposedPull> {
  checkProposal(proposal);
  const { repository, base, branch, permit } = proposal;
  const earlier = await findPull(api, proposal, signal);
  const parent = await expecting('read', () => readCommit(api, repository, base, signal));
  if (earlier !== undefined) {
    await permit?.();
    const tree = await createTree(api, proposal, parent.tree, signal);
    if (await isProposed(api, proposal, tree, earlier.commit, signal)) return earlier;
    throw new ContextGitError('changed', { place: earlier.url });
  }

  const verify = (): Promise<void> => verifyTarget(api, proposal, signal);
  await verify();
  const tree = await createTree(api, proposal, parent.tree, signal);
  const commit = await prepareBranch(api, proposal, tree, verify, signal);
  try {
    await verify();
  } catch (cause) {
    throw new ContextGitError('interrupted', { place: branch, cause });
  }
  return createPullRequest(api, proposal, commit, signal);
}

/**
 * Finds the pull request of an earlier attempt before the content is prepared
 * again. A merge moves the target, so a repeated confirmation can only be
 * checked at the commit that it was created from.
 */
export async function findEarlier(
  api: GitHubApi,
  proposal: Destination & Pick<Proposal, 'title'>,
  signal?: AbortSignal,
): Promise<EarlierPull | undefined> {
  const pull = await findPull(api, proposal, signal);
  if (pull === undefined) return undefined;
  const commit = await expecting('read', () => readCommit(api, proposal.repository, pull.commit, signal));
  const [base] = commit.parents;
  if (!isSingle(commit, base, proposal.title)) throw new ContextGitError('changed', { place: pull.url });
  return { ...pull, base };
}

function checkProposal({ target, branch, files }: Proposal): void {
  const paths = new Set(files.map(({ path }) => path));
  if (branch === target || paths.size === 0 || paths.size !== files.length) {
    throw new ContextGitError('policy');
  }
}

/** Rejects unless the proposal still applies to the latest version and may be shared. */
async function verifyTarget(
  api: GitHubApi,
  { repository, target, base, onlyDefault, permit }: Proposal,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (onlyDefault) {
    const found = fields(await expecting('read', () => api(`repos/${repository}`, signal)));
    if (!sameName(found.full_name, githubSite(repository).name)) throw new ContextGitError('read');
    if (found.default_branch !== target) throw new ContextGitError('conflict');
  }
  // A branch that is gone has changed as well, but a failed request says nothing about it.
  const latest = await expecting('read', () => findBranch(api, repository, target, signal));
  if (latest !== base) throw new ContextGitError('conflict');
  await permit?.();
}

function createObject(
  api: GitHubApi,
  repository: string,
  kind: 'trees' | 'commits',
  payload: object,
  signal: AbortSignal | undefined,
): Promise<string> {
  return expecting('write', async () =>
    objectId(fields(await api(`repos/${repository}/git/${kind}`, signal, payload)).sha),
  );
}

/** The same files always have the same tree, so a retry adds nothing. */
async function createTree(
  api: GitHubApi,
  { repository, files }: Proposal,
  baseTree: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const entries = files.map(({ path, text }) => {
    const entry = { path, mode: '100644', type: 'blob' };
    return text === null ? { ...entry, sha: null } : { ...entry, content: text };
  });
  const tree = await createObject(api, repository, 'trees', { base_tree: baseTree, tree: entries }, signal);
  if (tree === baseTree) throw new ContextGitError('write');
  return tree;
}

/** Returns the commit of the branch, which can be from an earlier attempt. */
async function prepareBranch(
  api: GitHubApi,
  proposal: Proposal,
  tree: string,
  verify: () => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<string> {
  const { repository, base, branch, title } = proposal;
  const find = (): Promise<string | undefined> =>
    expecting('write', () => findBranch(api, repository, branch, signal));
  let head = await find();
  if (head === undefined) {
    const payload = { tree, parents: [base], message: title };
    const commit = await createObject(api, repository, 'commits', payload, signal);
    await verify();
    // The reply can be lost, so only the branch itself tells whether it was created.
    const ref = { ref: `refs/heads/${branch}`, sha: commit };
    await api(`repos/${repository}/git/refs`, signal, ref).catch(() => undefined);
    head = await find();
    if (head === undefined) throw new ContextGitError('write');
  }
  if (await isProposed(api, proposal, tree, head, signal)) return head;
  throw new ContextGitError('changed', { place: branch });
}

async function isProposed(
  api: GitHubApi,
  { repository, base, title }: Proposal,
  tree: string,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const found = await expecting('read', () => readCommit(api, repository, commit, signal));
  return found.tree === tree && isSingle(found, base, title);
}

/** Whether a commit is the only one on top of the base and has the title of the proposal. */
function isSingle({ parents, message }: CommitObject, base: string, title: string): boolean {
  const titled = typeof message === 'string' && message.trim() === title.trim();
  return titled && parents.length === 1 && parents[0] === base;
}

async function createPullRequest(
  api: GitHubApi,
  proposal: Proposal,
  commit: string,
  signal: AbortSignal | undefined,
): Promise<ProposedPull> {
  const { repository, target, branch, title, body } = proposal;
  const payload = { title, head: branch, base: target, body, draft: true };
  // As with the branch, only a separate lookup is trusted. GitHub refuses a second open one.
  await api(`repos/${repository}/pulls`, signal, payload).catch(() => undefined);
  const created = await expecting('write', () => findPull(api, proposal, signal));
  if (created === undefined) throw new ContextGitError('write');
  if (created.commit !== commit) throw new ContextGitError('changed', { place: created.url });
  return created;
}
