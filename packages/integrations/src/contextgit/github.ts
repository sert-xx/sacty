import { commitPattern } from '@sacty/config/context';

import { fields, items, objectId, text } from './api.js';
import type { Fields, GitHubApi } from './api.js';
import { ContextGitError } from './error.js';
import { githubSite } from '@sacty/contracts/github';
import type { ContextRepository, ContextUpdate, SavedUpdate, TreeEntry } from './repository.js';

// An annotated tag can point to another tag.
const maxTags = 5;

export async function resolveRef(
  api: GitHubApi,
  repository: string,
  ref: string,
  signal?: AbortSignal,
): Promise<string> {
  if (commitPattern.test(ref)) return ref;
  const root = `repos/${repository}/git`;
  let found = fields(await api(`${root}/ref/${ref.replace(/^refs\//, '')}`, signal));
  if (found.ref !== ref) throw new ContextGitError('read');
  for (let depth = 0; depth < maxTags; depth++) {
    const target = fields(found.object);
    const id = objectId(target.sha);
    if (target.type === 'commit') return id;
    if (target.type !== 'tag') break;
    found = fields(await api(`${root}/tags/${id}`, signal));
  }
  throw new ContextGitError('read');
}

/** Returns nothing if the branch does not exist. A failed request never looks like that. */
export async function findBranch(
  api: GitHubApi,
  repository: string,
  branch: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const path = `repos/${repository}/git/matching-refs/heads/${encodeURIComponent(branch)}`;
  const found = items(await api(path, signal)).find(({ ref }) => ref === `refs/heads/${branch}`);
  return found === undefined ? undefined : objectId(fields(found.object).sha);
}

export interface CommitObject {
  tree: string;
  parents: string[];
  message: unknown;
}

export async function readCommit(
  api: GitHubApi,
  repository: string,
  commit: string,
  signal?: AbortSignal,
): Promise<CommitObject> {
  const found = fields(await api(`repos/${repository}/git/commits/${commit}`, signal));
  if (found.sha !== commit) throw new ContextGitError('read');
  return {
    tree: objectId(fields(found.tree).sha),
    parents: items(found.parents).map(({ sha }) => objectId(sha)),
    message: found.message,
  };
}

/** The entries of one tree, or with everything below them. An incomplete answer is an error. */
export async function readTree(
  api: GitHubApi,
  repository: string,
  tree: string,
  signal?: AbortSignal,
  { recursive = false }: { recursive?: boolean } = {},
): Promise<TreeEntry[]> {
  const path = `repos/${repository}/git/trees/${tree}${recursive ? '?recursive=1' : ''}`;
  const found = fields(await api(path, signal));
  if (found.sha !== tree || found.truncated !== false) throw new ContextGitError('read');
  return items(found.tree).map(parseEntry);
}

export async function readBlob(
  api: GitHubApi,
  repository: string,
  oid: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const blob = fields(await api(`repos/${repository}/git/blobs/${oid}`, signal));
  if (blob.sha !== oid || blob.encoding !== 'base64') throw new ContextGitError('read');
  return Buffer.from(text(blob.content), 'base64');
}

export function githubRepository(api: GitHubApi, repository: string): ContextRepository {
  return {
    resolve: (ref, signal) => resolveRef(api, repository, ref, signal),
    async list(commit, directory, signal) {
      let { tree } = await readCommit(api, repository, commit, signal);
      // Descending first keeps the rest of the repository out of the listing.
      for (const part of directory?.split('/') ?? []) {
        const entry = (await readTree(api, repository, tree, signal)).find(({ path }) => path === part);
        if (entry === undefined) return [];
        if (entry.type !== 'tree') throw new ContextGitError('read');
        tree = entry.oid;
      }
      return readTree(api, repository, tree, signal, { recursive: true });
    },
    read: ({ oid }, signal) => readBlob(api, repository, oid, signal),
  };
}

function parseEntry({ path, mode, type, sha, size }: Fields): TreeEntry {
  return {
    path: text(path),
    mode: text(mode),
    type: text(type),
    oid: objectId(sha),
    size: typeof size === 'number' ? size : Number.NaN,
  };
}

const commitMutation =
  'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}';

/** Updates the branch in one step. GitHub refuses it if the branch has moved. */
export async function saveDirectly(
  api: GitHubApi,
  repository: string,
  branch: string,
  update: ContextUpdate,
  signal?: AbortSignal,
): Promise<SavedUpdate> {
  const { ref, base, path, text: content, title } = update;
  const input = {
    branch: { repositoryNameWithOwner: githubSite(repository).name, branchName: branch },
    expectedHeadOid: base,
    message: { headline: title },
    fileChanges: { additions: [{ path, contents: Buffer.from(content).toString('base64') }] },
  };
  try {
    const reply = fields(
      await api(
        'graphql',
        signal,
        { query: commitMutation, variables: { input } },
        githubSite(repository).host,
      ),
    );
    if (reply.errors !== undefined) throw new ContextGitError('write');
    const created = fields(fields(reply.data).createCommitOnBranch);
    const commit = objectId(fields(created.commit).oid);
    return { commit, url: `${githubSite(repository).url}/commit/${commit}` };
  } catch {
    const latest = await resolveRef(api, repository, ref, signal).catch(() => base);
    throw new ContextGitError(latest === base ? 'write' : 'conflict');
  }
}
