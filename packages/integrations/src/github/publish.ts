import { githubSite } from '@sacty/contracts/github';
import { endpoint, repoRoute } from './gh.js';
import { setTimeout as sleep } from 'node:timers/promises';

import { PublicationError } from '@sacty/contracts/backend';
import type {
  PreviousPublication,
  Publication,
  PublicationRejection,
  Publisher,
} from '@sacty/contracts/backend';
import type { ProviderName } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { PinnedProject, Task, Version } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';
import { deltaPaths, fileData, inScope } from '@sacty/system/worktree';

import { differsBy } from './content.js';
import { GitHubError } from './error.js';
import type { GitHubFailure } from './error.js';
import { callApi, createVisible, decode, fields, items } from './gh.js';
import type { Gh } from './gh.js';
import { headBranch, pullNumber, pullUrl, readPull } from './pull.js';
import type { Pull } from './pull.js';
import { findBranch, presentName, readCommit, readSha, sameUrl, validRepo, validSha } from './repository.js';
import type { Commit } from './repository.js';
import { orchestrated, plain, pullRequestBody } from './text.js';
import type { Ruling } from './text.js';

export { headBranch } from './pull.js';

/**
 * A change that the application confirmed against its records. A person has
 * approved it, except with `pr_first`, where the merge is the approval.
 */
export interface Release {
  /** Already stored in the publishing state. An inspection takes it in a later state as well. */
  task: Task;
  /** The settings fixed at intake. */
  project: PinnedProject;
  version: Version;
  /** Required if an orchestrator decides. */
  ruling?: Ruling;
  /** The provider of the agent that wrote the change. The commit names it. */
  author?: ProviderName;
  /** Required if the runtime fetched the source. If given, only it writes to Git. */
  publisher?: Publisher;
  /** Repositories as owner/name that must not receive a new draft, also not under another name. */
  reserved?: readonly string[];
}

/** What identifies the commit of a version, whatever has become of its pull request. */
export type Target = Omit<Publication, 'patch' | 'body'>;

/** Whether this call may have written something that other people can see. */
interface Trace {
  visible: boolean;
}

/**
 * Publishes a draft and returns its address. It can be repeated after any
 * failure: existing objects are compared, never replaced, merged or edited.
 * After a revision, it instead adds one commit to the draft of the task. See
 * `updateDraft`.
 *
 * Only the code `unavailable` leaves open whether this version is on GitHub or can
 * still appear. `unwritten`, `refused`, `base_moved`, `settings` and `renamed` rule
 * it out for this call, but not for an earlier one that may still be running.
 * `changed` is the opposite: there is a pull request, but no longer the draft of
 * this version or, for a revision, of the one before. `previous_merged` is final: the
 * pull request was merged with exactly the version before this revision.
 */
export async function publishDraft(gh: Gh, release: Release, signal?: AbortSignal): Promise<string> {
  if (release.task.repair_pull || release.task.external_review) throw new GitHubError('target');
  const publication = createPublication(release);
  const { task, project, publisher } = release;
  // This process never writes to Git in place of a missing publisher.
  if (publisher === undefined && (task.remote_source === true || project.source === 'github')) {
    throw new GitHubError('publisher');
  }
  const { previous } = publication;
  const trace: Trace = { visible: false };
  try {
    if (previous === undefined) return await createDraft(gh, release, publication, trace, signal);
    return await updateDraft(gh, release, publication, previous, trace, signal);
  } catch (error) {
    throw explain(error, publication, trace);
  }
}

/**
 * Looks for what an earlier call has published where the merge is the approval, for
 * a caller that may not write any more. It compares like `publishDraft`, rejects with
 * the same codes and never writes. Undefined if this version is not on GitHub, which
 * says nothing about an earlier call that may still be running.
 */
export async function findPublished(
  gh: Gh,
  release: Release,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const target = identify(release);
  const { previous } = target;
  const { version } = release;
  try {
    if (previous === undefined) return await findIssued(gh, target, version, signal);
    return await findRevision(gh, target, previous, version, signal);
  } catch (error) {
    throw explain(error, target, { visible: false });
  }
}

/** Tells a failure before the first write from an unknown outcome. */
function explain(error: unknown, { github, previous }: Target, { visible }: Trace): unknown {
  if (!(error instanceof GitHubError)) return error;
  const unwritten = error.code === 'unavailable' && !visible;
  // With the address, the message tells what has become of the existing draft.
  if (previous !== undefined) {
    return new GitHubError(unwritten ? 'unwritten' : error.code, pullUrl(github, previous.number));
  }
  return unwritten ? new GitHubError('unwritten') : error;
}

async function createDraft(
  gh: Gh,
  { task, version, publisher, reserved }: Release,
  publication: Publication,
  trace: Trace,
  signal?: AbortSignal,
): Promise<string> {
  if (task.pr_first === true) {
    const issued = await findIssued(gh, publication, version, signal);
    if (issued !== undefined) return issued;
  }
  const earlier = await findEarlier(gh, publication, signal);
  // A draft that exists is only confirmed, whatever has been registered or renamed since.
  if (earlier === undefined) await requireUnreserved(gh, publication, reserved, signal);
  if (publisher !== undefined) return publishThrough(publisher, gh, publication, trace, signal);
  if (earlier === undefined) await requirePresentName(gh, publication, signal);
  const tree = await createTree(gh, publication, version.delta, signal);
  if (earlier === undefined) return publishHere(gh, publication, tree, trace, signal);
  if (await isIntended(gh, publication, tree, earlier.head, signal)) return earlier.url;
  throw new GitHubError('changed', earlier.url);
}

/**
 * Adds a revision to the draft that this task has published before, as the only
 * child of its last commit. The change still starts from the base of the task, so
 * a file that it no longer touches returns to that base. The base branch may have
 * moved on since then.
 *
 * It writes only while the branch and the open draft hold the previous commit, and
 * GitHub compares the branch once more as it moves it. So the work of other people
 * stays, and neither a deleted branch nor another pull request ever appears. If the
 * revision is already there, it is only confirmed, whatever people have done with
 * the pull request since. The same goes for one that brings back what is published.
 */
async function updateDraft(
  gh: Gh,
  { version, publisher, reserved }: Release,
  publication: Publication,
  previous: PreviousPublication,
  trace: Trace,
  signal?: AbortSignal,
): Promise<string> {
  const existing = await findRevision(gh, publication, previous, version, signal);
  if (existing !== undefined) return existing;

  await requireUnreserved(gh, publication, reserved, signal);
  let failure: GitHubFailure;
  if (publisher !== undefined) failure = await handOver(publisher, publication, trace, signal);
  else {
    const tree = await createTree(gh, publication, version.delta, signal);
    const content = { message: publication.message, tree, parents: [previous.head] };
    const commit = await createObject(gh, publication, 'commits', content, signal);
    // Somebody may have closed it or marked it as ready in the meantime.
    const latest = await readPull(gh, publication, previous.number, signal);
    if (!continues(latest, previous)) throw new GitHubError(interruption(latest, previous));
    failure = await moveBranch(gh, publication, previous, latest, commit, trace, signal);
  }
  return confirmUpdate(gh, publication, previous, version, failure, signal);
}

/**
 * Finds a revision that an earlier call has added to the pull request. It only
 * reads. Undefined while the open draft and its branch still hold the previous
 * commit. After any other change, it rejects.
 */
async function findRevision(
  gh: Gh,
  target: Target,
  previous: PreviousPublication,
  version: Version,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const { github } = target;
  const pull = await readPull(gh, target, previous.number, signal);
  if (!pull.intact) throw new GitHubError('changed');
  if (await holdsVersion(gh, target, version, pull.head, signal)) return pullUrl(github, previous.number);
  if (!continues(pull, previous)) throw new GitHubError(interruption(pull, previous));
  const tip = await findBranch(gh, github, headBranch(target), signal);
  if (tip === undefined) throw new GitHubError('changed');
  if (tip === previous.head) return undefined;
  // An earlier call may have moved the branch just now. The pull request follows with a delay.
  if (!(await holdsVersion(gh, target, version, tip, signal))) throw new GitHubError('changed');
  return confirmUpdate(gh, target, previous, version, 'unavailable', signal);
}

/** Whether nobody has touched the pull request since the previous publication. */
function continues({ intact, state, draft, head }: Pull, previous: PreviousPublication): boolean {
  return intact && state === 'open' && draft && head === previous.head;
}

/**
 * Why a revision cannot continue the pull request. Only a merge that ends with the
 * recorded commit is one of the version before. With any other commit, base or
 * branch, people have merged something else, and nobody can tell what it contains.
 */
function interruption({ intact, state, head }: Pull, previous: PreviousPublication): GitHubFailure {
  return intact && state === 'merged' && head === previous.head ? 'previous_merged' : 'changed';
}

/** Returns why the draft is unchanged, if it is. Only GitHub shows whether it has changed. */
async function handOver(
  publisher: Publisher,
  publication: Publication,
  trace: Trace,
  signal?: AbortSignal,
): Promise<GitHubFailure> {
  trace.visible = true;
  try {
    await publisher(publication, signal);
  } catch (error) {
    // Without a rejection, it may have written before it failed, and it can still be running.
    if (error instanceof PublicationError && error.code !== 'collision') return error.code;
  }
  return 'unavailable';
}

// The REST API only checks that a branch moves forward. After somebody has set the
// branch back, that would restore the removed commits. This compares the old commit.
const moveMutation = 'mutation($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}';

/** Moves the branch from the previous commit to its child. Returns why it is unchanged, if it is. */
async function moveBranch(
  gh: Gh,
  publication: Publication,
  previous: PreviousPublication,
  { repository }: Pull,
  commit: string,
  trace: Trace,
  signal?: AbortSignal,
): Promise<GitHubFailure> {
  const { node_id: repositoryId } = fields(repository);
  if (typeof repositoryId !== 'string' || repositoryId === '') throw new GitHubError('unavailable');
  const name = `refs/heads/${headBranch(publication)}`;
  const update = { name, beforeOid: previous.head, afterOid: commit, force: false };
  const input = { repositoryId, refUpdates: [update] };
  const payload = { query: moveMutation, variables: { input } };
  const refused = await attempt(trace, () =>
    createVisible(gh, endpoint(publication.github, 'graphql'), payload, signal),
  );
  return refused ? 'refused' : 'unavailable';
}

// How long to wait before each look at a pull request. GitHub shows a new commit there with a delay.
const confirmationDelays = [0, 500, 1000, 2000, 4000];

/**
 * Waits until the pull request shows the revision and returns its address. It
 * rejects with the given failure if the branch still holds the previous commit.
 */
async function confirmUpdate(
  gh: Gh,
  target: Target,
  previous: PreviousPublication,
  version: Version,
  failure: GitHubFailure,
  signal?: AbortSignal,
): Promise<string> {
  const { github } = target;
  for (const delay of confirmationDelays) {
    // After an abort, the next call fails.
    await sleep(delay, undefined, { signal }).catch(() => undefined);
    const pull = await readPull(gh, target, previous.number, signal);
    const { head, intact, state } = pull;
    if (!intact) throw new GitHubError('changed');
    if (head !== previous.head) {
      if (!(await holdsVersion(gh, target, version, head, signal))) throw new GitHubError('changed');
      return pullUrl(github, previous.number);
    }
    // Once it is closed, it no longer follows its branch.
    if (state !== 'open') throw new GitHubError(interruption(pull, previous));
    const tip = await findBranch(gh, github, headBranch(target), signal);
    if (tip === previous.head) throw new GitHubError(failure);
  }
  throw new GitHubError('unavailable');
}

/**
 * Finds what an earlier call has published where the merge is the approval. People
 * may have marked the draft as ready, merged or closed it before its address was
 * stored. That must neither hide it nor lead to a second one, so nothing is written.
 */
async function findIssued(
  gh: Gh,
  target: Target,
  version: Version,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const pull = await findPull(gh, target, () => true, signal);
  if (pull === undefined) return undefined;
  if (await holdsVersion(gh, target, version, pull.head, signal)) return pull.url;
  throw new GitHubError('changed', pull.url);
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
export async function requireUnreserved(
  gh: Gh,
  { github }: Publication,
  reserved: readonly string[] = [],
  signal?: AbortSignal,
): Promise<void> {
  const isDestination = (name: string | undefined): boolean => name?.toLowerCase() === github.toLowerCase();
  if (reserved.some(isDestination)) throw new GitHubError('settings');
  for (const name of reserved) {
    if (githubSite(name).host !== githubSite(github).host) continue;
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

function createPublication(release: Release): Publication {
  const { task, version, ruling } = release;
  const { candidate } = task;
  if (task.state !== 'publishing' || candidate === undefined) throw new GitHubError('not_ready');
  if (orchestrated(task)) {
    const record = ruling?.record;
    if (record?.judgment.verdict !== 'pass' || record.digest !== candidate.digest) {
      throw new GitHubError('not_ready');
    }
  }
  const target = identify(release);
  // A task that has a pull request only goes on there. Without its last commit, nothing can be compared.
  if (task.published_url !== undefined && target.previous === undefined) throw new GitHubError('target');
  return { ...target, patch: version.patch, body: pullRequestBody(task, candidate, ruling) };
}

/** Rejects a version or a destination other than the ones that the task has fixed. */
export function identify({ task, project, version, author }: Release): Target {
  const { id, base, branch, github = '', candidate, input } = task;
  if (candidate === undefined) throw new GitHubError('not_ready');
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
  const key = task.origin?.ticket?.key ?? task.member?.ticket_key;
  const title = `${issue > 0 ? 'fix' : 'feat'}: ${key ? key + ' ' : ''}${plain(input.title)}`;
  const trailers = [`Sacty-Task: ${id}`];
  if (author === 'codex') trailers.push('Co-authored-by: Codex <codex@openai.com>');
  const previous = previousOf(task, github);
  return {
    id,
    github,
    branch,
    base,
    issue,
    title,
    message: `${title}\n\n${trailers.join('\n')}`,
    ...(previous !== undefined && { previous }),
  };
}

/** What a revision continues. Undefined for the first version. */
function previousOf(
  { pr_previous: head, published_url: url = '' }: Task,
  github: string,
): PreviousPublication | undefined {
  if (head === undefined) return undefined;
  if (!validSha(head)) throw new GitHubError('target');
  return { head, number: pullNumber(github, url) };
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
function describes({ parents, message }: Commit, target: Target): boolean {
  return (
    parents.length === 1 &&
    parents[0] === (target.previous?.head ?? target.base) &&
    typeof message === 'string' &&
    message.trim() === target.message.trim()
  );
}

/**
 * Whether a commit is exactly this version, with the whole change since the base.
 * It only reads, so it also suits a finished pull request. A revision that brings
 * back the content of the previous commit adds none, so that one has it as well.
 */
export async function holdsVersion(
  gh: Gh,
  target: Target,
  { delta }: Version,
  head: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const { github, base, previous } = target;
  const commit = await readCommit(gh, github, head, signal);
  if (head !== previous?.head && !describes(commit, target)) return false;
  const original = await readCommit(gh, github, base, signal);
  return differsBy(gh, github, { before: original.tree, after: commit.tree }, delta, signal);
}

/** Whether a commit contains exactly the tree that this call has prepared. */
async function isIntended(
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
  return readSha(fields(await callApi(gh, repoRoute(github, `/git/${kind}`), signal, payload)).sha);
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
    const refused = await attempt(trace, () => createVisible(gh, repoRoute(github, `/git/refs`), ref, signal));
    head = await findBranch(gh, github, name, signal);
    if (head === undefined) throw new GitHubError(refused ? 'refused' : 'unavailable');
  }
  if (!(await isIntended(gh, publication, tree, head, signal))) throw new GitHubError('collision');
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
  return createVisible(gh, repoRoute(github, `/pulls`), payload, signal);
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

/** The pull request on the branch of the task. Its commit still has to be verified. */
interface Draft {
  url: string;
  head: string;
}

/**
 * Any other pull request on the branch needs a person, because somebody has
 * changed or replaced the draft. The state of the base does not matter here.
 */
function findDraft(gh: Gh, publication: Publication, signal?: AbortSignal): Promise<Draft | undefined> {
  const isDraft = (pull: ListedPull): boolean => pull.state === 'OPEN' && pull.isDraft === true;
  return findPull(gh, publication, isDraft, signal);
}

type ListedPull = Readonly<Record<string, unknown>>;

/** Rejects unless the only pull request on the branch has the right base and an accepted state. */
async function findPull(
  gh: Gh,
  target: Target,
  accepts: (pull: ListedPull) => boolean,
  signal?: AbortSignal,
): Promise<Draft | undefined> {
  const { github, branch } = target;
  const name = headBranch(target);
  const filter = ['--repo', github, '--head', name, '--state', 'all', '--limit', '100'];
  const output = await gh(['pr', 'list', ...filter, '--json', pullFields.join(',')], { signal });
  // Anyone can use the same branch name in a fork.
  const pulls = items(decode(output)).filter(
    (pull) => pull.headRefName === name && pull.isCrossRepository !== true,
  );
  const [pull] = pulls;
  if (pull === undefined) return undefined;
  const { url, number } = pull;
  if (typeof number !== 'number' || number < 1 || !sameUrl(url, `${githubSite(github).url}/pull/${number}`)) {
    throw new GitHubError('collision');
  }
  const intact = pull.baseRefName === branch && accepts(pull);
  if (pulls.length > 1 || !intact) throw new GitHubError('changed', url);
  return { url, head: readSha(pull.headRefOid) };
}

function addressOf({ url, head }: Draft, verified: string): string {
  if (head !== verified) throw new GitHubError('changed', url);
  return url;
}
