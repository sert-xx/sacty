import { PublicationError } from '@sacty/contracts/backend';
import type { Publication, PublicationRejection, Publisher } from '@sacty/contracts/backend';
import type { ProviderName } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { PinnedProject, Task, Version } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { deltaPaths, fileData, inScope } from '@sacty/system/worktree';

import { GitHubError } from './error.js';
import { callApi, createVisible, decode, fields, items } from './gh.js';
import type { Gh } from './gh.js';
import { findBranch, presentName, readCommit, readSha, sameUrl, validRepo, validSha } from './repository.js';
import type { Commit } from './repository.js';
import { orchestrated, plain, pullRequestBody } from './text.js';
import type { Ruling } from './text.js';

/** A change that a person approved and the application confirmed against its records. */
export interface Release {
  /** Already stored in the publishing state. */
  task: Task;
  /** The settings fixed at intake. */
  project: PinnedProject;
  version: Version;
  /** Required if an orchestrator decides. */
  ruling?: Ruling;
  /** The provider of the agent that wrote the change. */
  author?: ProviderName;
  /** Required if the runtime fetched the source. If given, only it writes to Git. */
  publisher?: Publisher;
  /** Repositories as owner/name that must not receive a new draft, also not under another name. */
  reserved?: readonly string[];
}

/** The branch of a task. Every publisher has to use exactly this name. */
export function headBranch({ id, issue }: Pick<Publication, 'id' | 'issue'>): string {
  return `feat/issue-${issue}-sacty-${id.slice(0, 16)}`;
}

/** Whether this call may have written something that other people can see. */
interface Trace {
  visible: boolean;
}

/**
 * Publishes a draft and returns its address. It can be repeated after any
 * failure: existing objects are compared, never replaced, merged or edited.
 *
 * Only the code `unavailable` leaves open whether a draft exists or can still
 * appear. `unwritten`, `refused`, `base_moved`, `settings` and `renamed` rule it
 * out for this call, but not for an earlier one that may still be running.
 * `changed` is the opposite: there is a pull request, but no longer the approved draft.
 */
export async function publishDraft(gh: Gh, release: Release, signal?: AbortSignal): Promise<string> {
  const publication = createPublication(release);
  const { task, project, publisher, version } = release;
  // This process never writes to Git in place of a missing publisher.
  if (publisher === undefined && (task.remote_source === true || project.source === 'github')) {
    throw new GitHubError('publisher');
  }
  const trace: Trace = { visible: false };
  try {
    const earlier = await findEarlier(gh, publication, signal);
    // A draft that exists is only confirmed, whatever has been registered or renamed since.
    if (earlier === undefined) await requireUnreserved(gh, publication, release.reserved, signal);
    if (publisher !== undefined) return await publishThrough(publisher, gh, publication, trace, signal);
    if (earlier === undefined) await requirePresentName(gh, publication, signal);
    const tree = await createTree(gh, publication, version.delta, signal);
    if (earlier === undefined) return await publishHere(gh, publication, tree, trace, signal);
    if (await isApproved(gh, publication, tree, earlier.head, signal)) return earlier.url;
    throw new GitHubError('changed', earlier.url);
  } catch (error) {
    const unclear = error instanceof GitHubError && error.code === 'unavailable';
    if (unclear && !trace.visible) throw new GitHubError('unwritten');
    throw error;
  }
}

/**
 * Looks for the draft of an earlier call. Only while there is none does the base
 * have to be the approved one. The commit of a draft stays the same when the
 * base moves on, so a moved base must not hide that it exists.
 */
async function findEarlier(gh: Gh, publication: Publication, signal?: AbortSignal): Promise<Draft | undefined> {
  const draft = await findDraft(gh, publication, signal);
  if (draft === undefined) await requireBase(gh, publication, signal);
  return draft;
}

/**
 * Rejects if the destination is one of the reserved repositories. A name that this
 * login does not find cannot be the destination, which it has just read. Without
 * an answer, nothing is known, so nothing is created.
 */
async function requireUnreserved(
  gh: Gh,
  { github }: Publication,
  reserved: readonly string[] = [],
  signal?: AbortSignal,
): Promise<void> {
  const isDestination = (name: string | undefined): boolean => name?.toLowerCase() === github.toLowerCase();
  if (reserved.some(isDestination)) throw new GitHubError('settings');
  for (const name of reserved) {
    if (isDestination(await presentName(gh, name, signal))) throw new GitHubError('settings');
  }
}

/**
 * The permission names one repository. Without this, a write could follow a former
 * name to another owner. A publisher elsewhere confirms the name itself.
 */
async function requirePresentName(gh: Gh, { github }: Publication, signal?: AbortSignal): Promise<void> {
  const name = await presentName(gh, github, signal);
  if (name === undefined) throw new GitHubError('unavailable');
  if (name.toLowerCase() !== github.toLowerCase()) throw new GitHubError('renamed');
}

async function publishHere(
  gh: Gh,
  publication: Publication,
  tree: string,
  trace: Trace,
  signal?: AbortSignal,
): Promise<string> {
  const head = await createBranch(gh, publication, tree, trace, signal);
  // Another call may have finished in the meantime.
  const existing = await findEarlier(gh, publication, signal);
  if (existing !== undefined) return addressOf(existing, head);
  if ((await findBranch(gh, publication.github, headBranch(publication), signal)) !== head) {
    throw new GitHubError('collision');
  }
  const refused = await attempt(trace, () => createPull(gh, publication, signal));
  const created = await findDraft(gh, publication, signal);
  if (created === undefined) throw new GitHubError(refused ? 'refused' : 'unavailable');
  return addressOf(created, head);
}

/**
 * Neither a success nor a failure that the publisher reports is enough. GitHub is
 * read separately. A rejection only covers this call, so a draft that is there
 * all the same comes from another one, and its content is not verified yet.
 */
async function publishThrough(
  publisher: Publisher,
  gh: Gh,
  publication: Publication,
  trace: Trace,
  signal?: AbortSignal,
): Promise<string> {
  trace.visible = true;
  let reported: string | undefined;
  let rejection: PublicationRejection | undefined;
  try {
    reported = await publisher(publication, signal);
  } catch (error) {
    // Without a rejection, it may have written before it failed, and it can still be running.
    if (error instanceof PublicationError) rejection = error.code;
  }
  const draft = await findDraft(gh, publication, signal);
  if (validSha(reported)) {
    if (draft !== undefined) return addressOf(draft, reported);
  } else if (rejection === 'collision' || (await hasForeignWork(gh, publication, draft, signal))) {
    throw draft === undefined ? new GitHubError('collision') : new GitHubError('changed', draft.url);
  } else if (rejection !== undefined && draft === undefined) {
    throw new GitHubError(rejection);
  }
  throw new GitHubError('unavailable');
}

/**
 * Finds work that no repetition can complete. Without a verified commit, nothing
 * confirms a draft: the content of the branch is only compared by the publisher.
 */
async function hasForeignWork(
  gh: Gh,
  publication: Publication,
  draft: Draft | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  const { github } = publication;
  const head = draft?.head ?? (await findBranch(gh, github, headBranch(publication), signal));
  return head !== undefined && !describes(await readCommit(gh, github, head, signal), publication);
}

function createPublication({ task, project, version, ruling, author }: Release): Publication {
  const { id, base, branch, github = '', candidate, input } = task;
  if (task.state !== 'publishing' || candidate === undefined) throw new GitHubError('not_ready');
  if (orchestrated(task)) {
    const record = ruling?.record;
    if (record?.judgment.verdict !== 'pass' || record.digest !== candidate.digest) {
      throw new GitHubError('not_ready');
    }
  }
  const paths = deltaPaths(version.delta);
  const scopes = [project.source_paths, project.allowed_paths, input.allowed_paths];
  if (
    !validRepo(github) ||
    github !== project.github ||
    branch === '' ||
    branch !== project.branch ||
    !/^[0-9a-f]{32}$/.test(id) ||
    !validSha(base) ||
    version.patch === '' ||
    digest(version) !== candidate.digest ||
    paths.length === 0 ||
    !paths.every((path) => scopes.every((scope) => inScope(path, scope)))
  ) {
    throw new GitHubError('target');
  }
  const issue = input.issue ?? 0;
  const title = `${issue > 0 ? 'fix' : 'feat'}: ${plain(input.title)}`;
  const trailers = [`Sacty-Task: ${id}`];
  if (author === 'codex') trailers.push('Co-authored-by: Codex <codex@openai.com>');
  return {
    id,
    github,
    branch,
    base,
    issue,
    title,
    message: `${title}\n\n${trailers.join('\n')}`,
    patch: version.patch,
    body: pullRequestBody(task, candidate, ruling),
  };
}

async function requireBase(gh: Gh, publication: Publication, signal?: AbortSignal): Promise<void> {
  const { github, branch, base } = publication;
  if ((await findBranch(gh, github, branch, signal)) !== base) throw new GitHubError('base_moved');
}

/**
 * Sends one write that other people can see and tells whether GitHub refused it.
 * Any other error is dropped, because reading the result decides.
 */
async function attempt(trace: Trace, write: () => Promise<void>): Promise<boolean> {
  trace.visible = true;
  try {
    await write();
    return false;
  } catch (error) {
    return error instanceof GitHubError && error.code === 'refused';
  }
}

/** Compares the parent and the message of a commit. Git ends a message with a line break. */
function describes({ parents, message }: Commit, publication: Publication): boolean {
  return (
    parents.length === 1 &&
    parents[0] === publication.base &&
    typeof message === 'string' &&
    message.trim() === publication.message.trim()
  );
}

/** Whether a commit contains exactly the approved change. */
async function isApproved(
  gh: Gh,
  publication: Publication,
  tree: string,
  head: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const commit = await readCommit(gh, publication.github, head, signal);
  return commit.tree === tree && describes(commit, publication);
}

/** Creates a Git object. Nobody sees it before a branch refers to it. */
async function createObject(
  gh: Gh,
  { github }: Publication,
  kind: 'blobs' | 'trees' | 'commits',
  payload: object,
  signal?: AbortSignal,
): Promise<string> {
  return readSha(fields(await callApi(gh, `repos/${github}/git/${kind}`, signal, payload)).sha);
}

/** Applies the change to the approved base, without a checkout. The same change always has the same tree. */
async function createTree(
  gh: Gh,
  publication: Publication,
  delta: Delta,
  signal?: AbortSignal,
): Promise<string> {
  const original = await readCommit(gh, publication.github, publication.base, signal);
  const entries = await treeEntries(delta, (content) =>
    createObject(gh, publication, 'blobs', { content, encoding: 'base64' }, signal),
  );
  const payload = { base_tree: original.tree, tree: entries };
  const tree = await createObject(gh, publication, 'trees', payload, signal);
  if (tree === original.tree) throw new GitHubError('target');
  return tree;
}

/** Creates the branch unless it exists, and returns its verified commit. */
async function createBranch(
  gh: Gh,
  publication: Publication,
  tree: string,
  trace: Trace,
  signal?: AbortSignal,
): Promise<string> {
  const { github, base, message } = publication;
  const name = headBranch(publication);
  let head = await findBranch(gh, github, name, signal);
  if (head === undefined) {
    const commit = await createObject(gh, publication, 'commits', { message, tree, parents: [base] }, signal);
    await requireBase(gh, publication, signal);
    // This fails if the branch exists by now. It never moves a branch.
    const ref = { ref: `refs/heads/${name}`, sha: commit };
    const refused = await attempt(trace, () => createVisible(gh, `repos/${github}/git/refs`, ref, signal));
    head = await findBranch(gh, github, name, signal);
    if (head === undefined) throw new GitHubError(refused ? 'refused' : 'unavailable');
  }
  if (!(await isApproved(gh, publication, tree, head, signal))) throw new GitHubError('collision');
  return head;
}

interface TreeEntry {
  path: string;
  type: 'blob';
  mode: '100644' | '100755';
  content?: string;
  /** Null deletes the file. */
  sha?: string | null;
}

async function treeEntries(
  delta: Delta,
  createBlob: (base64: string) => Promise<string>,
): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = [];
  for (const path of deltaPaths(delta)) {
    const file = delta[path] ?? null;
    const entry: TreeEntry = { path, type: 'blob', mode: file?.executable ? '100755' : '100644' };
    const content = file === null ? undefined : textContent(fileData(file));
    if (file === null) entry.sha = null;
    else if (content === undefined) entry.sha = await createBlob(file.data);
    else entry.content = content;
    entries.push(entry);
  }
  return entries;
}

/** A tree takes content only as text. Other bytes would be altered without an error. */
function textContent(data: Buffer): string | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    return text.includes('\0') ? undefined : text;
  } catch {
    return undefined;
  }
}

/** GitHub refuses a second open pull request from the same branch. */
function createPull(gh: Gh, publication: Publication, signal?: AbortSignal): Promise<void> {
  const { github, branch, title, body } = publication;
  const payload = { title, body, head: headBranch(publication), base: branch, draft: true };
  return createVisible(gh, `repos/${github}/pulls`, payload, signal);
}

const pullFields = [
  'url',
  'number',
  'headRefName',
  'headRefOid',
  'baseRefName',
  'isCrossRepository',
  'isDraft',
  'state',
];

/** An open draft on the branch of the task. Its commit still has to be verified. */
interface Draft {
  url: string;
  head: string;
}

/**
 * Any other pull request on the branch needs a person, because somebody has
 * changed or replaced the draft. The state of the base does not matter here.
 */
async function findDraft(gh: Gh, publication: Publication, signal?: AbortSignal): Promise<Draft | undefined> {
  const { github, branch } = publication;
  const name = headBranch(publication);
  const filter = ['--repo', github, '--head', name, '--state', 'all', '--limit', '100'];
  const output = await gh(['pr', 'list', ...filter, '--json', pullFields.join(',')], { signal });
  // Anyone can use the same branch name in a fork.
  const pulls = items(decode(output)).filter(
    (pull) => pull.headRefName === name && pull.isCrossRepository !== true,
  );
  const [pull] = pulls;
  if (pull === undefined) return undefined;
  const { url, number } = pull;
  if (
    typeof number !== 'number' ||
    number < 1 ||
    !sameUrl(url, `https://github.com/${github}/pull/${number}`)
  ) {
    throw new GitHubError('collision');
  }
  const intact = pull.baseRefName === branch && pull.state === 'OPEN' && pull.isDraft === true;
  if (pulls.length > 1 || !intact) throw new GitHubError('changed', url);
  return { url, head: readSha(pull.headRefOid) };
}

function addressOf({ url, head }: Draft, verified: string): string {
  if (head !== verified) throw new GitHubError('changed', url);
  return url;
}
