import { githubSite, validGithubId } from '@sacty/contracts/github';
import type { Creator, Issue } from '@sacty/contracts/task';
import type { Entry } from '@sacty/contracts/worktree';
import { short } from '@sacty/domain/policy';
import { inSources, maxFile, validateSourcePaths } from '@sacty/system/worktree';

import { GitHubError } from './error.js';
import { callApi, fields, items, repoRoute } from './gh.js';
import type { Gh } from './gh.js';

const shaPattern = /^[0-9a-f]{40}$/;
/** GitHub shows this one account in place of every deleted one. */
const ghostId = 10137;

export function validSha(value: unknown): value is string {
  return typeof value === 'string' && shaPattern.test(value);
}

export function readSha(value: unknown): string {
  if (!validSha(value)) throw new GitHubError('unavailable');
  return value;
}

export function validRepo(repo: string): boolean {
  return validGithubId(repo);
}

function requireRepo(repo: string): void {
  if (!validRepo(repo)) throw new GitHubError('unavailable');
}

/** A renamed or transferred repository answers with another address. */
export function sameUrl(value: unknown, expected: string): value is string {
  return typeof value === 'string' && value.toLowerCase() === expected.toLowerCase();
}

/**
 * The present name of a repository. GitHub leads a former name to the renamed or
 * transferred repository. Undefined only if GitHub answers that this login finds
 * nothing there. Any other failure must not look like that.
 */
export async function presentName(gh: Gh, repo: string, signal?: AbortSignal): Promise<string | undefined> {
  requireRepo(repo);
  const { host, path } = repoRoute(repo);
  const args = ['api', '--hostname', host, path, '--include', '--jq', '.full_name'];
  let output: string;
  try {
    output = await gh(args, { signal });
  } catch (error) {
    if (error instanceof GitHubError && error.status === 404) return undefined;
    throw new GitHubError('unavailable');
  }
  // The headers come first. Without them, a missing repository looks like a lost connection.
  const name = output.trimEnd().split('\n').at(-1) ?? '';
  if (name.includes('/') && name.split('/').length !== 2) throw new GitHubError('unavailable');
  requireRepo(name);
  return host === 'github.com' ? name : host + '/' + name;
}

/** The login can be changed and reused by someone else. Only the number is stable. */
function issueAuthor(user: unknown): Creator | undefined {
  if (user === undefined || user === null) return undefined;
  const { id, login } = fields(user);
  if (id === ghostId) return undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new GitHubError('unavailable');
  if (typeof login !== 'string' || !short(login, 100)) throw new GitHubError('unavailable');
  return { id: String(id), name: login, source: 'github' };
}

export async function readIssue(gh: Gh, repo: string, number: number, signal?: AbortSignal): Promise<Issue> {
  requireRepo(repo);
  if (!Number.isSafeInteger(number) || number < 1) throw new GitHubError('issue');
  const issue = fields(await callApi(gh, repoRoute(repo, `/issues/${number}`), signal));
  const { title, body, html_url: url, state, pull_request: pull, user } = issue;
  // The API also returns a pull request as an issue.
  const isPull = pull !== undefined && pull !== null;
  const expected = `${githubSite(repo).url}/issues/${number}`;
  if (isPull || issue.number !== number || state !== 'open' || !sameUrl(url, expected)) {
    throw new GitHubError('issue');
  }
  if (typeof title !== 'string' || (typeof body !== 'string' && body !== null && body !== undefined)) {
    throw new GitHubError('unavailable');
  }
  const author = issueAuthor(user);
  return { title, body: body ?? '', url, ...(author === undefined ? {} : { author }) };
}

/** Returns nothing if the branch does not exist. */
export async function findBranch(
  gh: Gh,
  repo: string,
  branch: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // Unlike a missing branch, a failed request must not look like an empty result.
  const path = repoRoute(repo, `/git/matching-refs/heads/${encodeURIComponent(branch)}`);
  const found = items(await callApi(gh, path, signal)).find(({ ref }) => ref === `refs/heads/${branch}`);
  return found === undefined ? undefined : readSha(fields(found.object).sha);
}

export async function resolveBranch(
  gh: Gh,
  repo: string,
  branch: string,
  signal?: AbortSignal,
): Promise<string> {
  requireRepo(repo);
  const head = branch === '' ? undefined : await findBranch(gh, repo, branch, signal);
  if (head === undefined) throw new GitHubError('unavailable');
  return head;
}

export interface Commit {
  tree: string;
  parents: string[];
  message: unknown;
}

export async function readCommit(gh: Gh, repo: string, sha: string, signal?: AbortSignal): Promise<Commit> {
  const commit = fields(await callApi(gh, repoRoute(repo, `/git/commits/${sha}`), signal));
  if (commit.sha !== sha) throw new GitHubError('unavailable');
  return {
    tree: readSha(fields(commit.tree).sha),
    parents: items(commit.parents).map((parent) => readSha(parent.sha)),
    message: commit.message,
  };
}

/** Lists the files of a commit without their content. The runtime fetches the source itself. */
export async function listFiles(
  gh: Gh,
  repo: string,
  commit: string,
  paths: readonly string[] | undefined,
  signal?: AbortSignal,
): Promise<Entry[]> {
  requireRepo(repo);
  readSha(commit);
  validateSourcePaths(paths);
  const { tree } = await readCommit(gh, repo, commit, signal);
  const whole = await readTree(gh, repo, tree, true, signal);
  if (!whole.truncated) return selectFiles(whole.items, paths);
  // GitHub cuts off the list of a very large repository. Parts of it can still be complete.
  if (paths === undefined) throw new GitHubError('truncated');
  const found = new Map<string, Entry>();
  for (const path of paths) {
    const part = await listPath(gh, repo, tree, path, signal);
    for (const entry of selectFiles(part, paths)) found.set(entry.path, entry);
  }
  return [...found.values()];
}

type Fields = ReturnType<typeof fields>;

export async function readTree(
  gh: Gh,
  repo: string,
  tree: string,
  recursive: boolean,
  signal: AbortSignal | undefined,
): Promise<{ items: Fields[]; truncated: boolean }> {
  const query = recursive ? '?recursive=1' : '';
  const listing = fields(await callApi(gh, repoRoute(repo, `/git/trees/${tree}${query}`), signal));
  const { sha, truncated } = listing;
  if (sha !== tree || typeof truncated !== 'boolean') throw new GitHubError('unavailable');
  return { items: items(listing.tree), truncated };
}

/** Goes down to one file or directory, so that the rest of the repository is not listed. */
async function listPath(
  gh: Gh,
  repo: string,
  root: string,
  path: string,
  signal: AbortSignal | undefined,
): Promise<Fields[]> {
  const parts = path.split('/');
  let tree = root;
  for (const [index, part] of parts.entries()) {
    const level = await readTree(gh, repo, tree, false, signal);
    if (level.truncated) throw new GitHubError('truncated');
    const entry = level.items.find((item) => item.path === part);
    if (entry === undefined) return [];
    if (entry.type !== 'tree') return index === parts.length - 1 ? [{ ...entry, path }] : [];
    tree = readSha(entry.sha);
  }
  const { items: below, truncated } = await readTree(gh, repo, tree, true, signal);
  if (truncated) throw new GitHubError('truncated');
  return below.map((entry) => ({ ...entry, path: `${path}/${String(entry.path)}` }));
}

function selectFiles(listed: readonly Fields[], paths: readonly string[] | undefined): Entry[] {
  const entries: Entry[] = [];
  for (const { path, type, mode, sha, size } of listed) {
    // Links and submodules are left out, like in a local inventory.
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue;
    if (typeof path !== 'string') throw new GitHubError('unavailable');
    if (!inSources(path, paths)) continue;
    if (!validSize(size)) throw new GitHubError('unavailable');
    entries.push({ path, oid: readSha(sha), size });
  }
  return entries;
}

function validSize(size: unknown): size is number {
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0;
}

/** Reads one listed file, such as a dependency manifest. */
export async function readFile(gh: Gh, repo: string, entry: Entry, signal?: AbortSignal): Promise<Buffer> {
  requireRepo(repo);
  const oid = readSha(entry.oid);
  if (!inSources(entry.path) || !validSize(entry.size) || entry.size > maxFile) {
    throw new GitHubError('unavailable');
  }
  const blob = fields(await callApi(gh, repoRoute(repo, `/git/blobs/${oid}`), signal));
  if (blob.sha !== oid || blob.encoding !== 'base64' || typeof blob.content !== 'string') {
    throw new GitHubError('unavailable');
  }
  const content = blob.content.replace(/[\r\n]/g, '');
  const data = Buffer.from(content, 'base64');
  if (data.length !== entry.size || data.toString('base64') !== content) {
    throw new GitHubError('unavailable');
  }
  return data;
}
