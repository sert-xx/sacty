import { githubSite } from '@sacty/contracts/github';
import { endpoint, repoRoute } from './gh.js';
import { maxPullCommentLength } from '@sacty/contracts/job';
import type { PullComment, PullFeed, PullRequestStatus, Task } from '@sacty/contracts/task';

import { GitHubError } from './error.js';
import { callApi, fields, items } from './gh.js';
import type { Gh } from './gh.js';
import { headBranch, pullNumber, pullUrl } from './pull.js';
import { readSha, sameUrl, validRepo, validSha } from './repository.js';

type Fields = ReturnType<typeof fields>;

/** How many people one look checks. Each one is a request. */
const maxLookups = 20;

const postFields =
  'id author{__typename login ...on User{databaseId}} body url createdAt publishedAt lastEditedAt isMinimized';
const page = 'pageInfo{hasPreviousPage}';

// A quiet pull request costs this one request. A list that is longer makes the feed partial.
const feedQuery = `query($owner:String!,$name:String!,$number:Int!,$ci:Boolean!){
repository(owner:$owner,name:$name){pullRequest(number:$number){
number url state isDraft headRefName headRefOid baseRefName headRepository{url}
commits(last:1)@include(if:$ci){nodes{commit{oid statusCheckRollup{state}}}}
comments(last:100){${page} nodes{${postFields}}}
reviews(last:100){${page} nodes{${postFields} state commit{oid}}}
reviewThreads(last:100){${page} nodes{isResolved isOutdated path line diffSide
comments(last:30){${page} nodes{${postFields} state originalCommit{oid}
replyTo{id} pullRequestReview{state isMinimized commit{oid}}}}}}
}}}`;

const states: ReadonlyMap<unknown, PullRequestStatus> = new Map<unknown, PullRequestStatus>([
  ['OPEN', 'open'],
  ['CLOSED', 'closed'],
  ['MERGED', 'merged'],
]);

const ciStates: ReadonlyMap<unknown, PullFeed['ci']> = new Map<unknown, PullFeed['ci']>([
  ['SUCCESS', 'success'],
  ['EXPECTED', 'pending'],
  ['PENDING', 'pending'],
  ['ERROR', 'failure'],
  ['FAILURE', 'failure'],
]);

/** The account of a person. The login can be changed and reused by someone else. */
interface Person {
  id: number;
  login: string;
}

interface Post {
  comment: PullComment;
  /** Absent for an app, an organization and a deleted account. None of them is ever trusted. */
  person?: Person;
}

/**
 * Reads the state of a published pull request, its checks and what people have
 * written there, without writing anything.
 *
 * The commit in `pr_head` was compared with the version when it was recorded, and
 * a commit never changes. So any other one is `changed`, also if it was merged.
 * Without that record nothing can be compared, and this rejects before any request.
 */
export async function readFeed(gh: Gh, task: Task, signal?: AbortSignal): Promise<PullFeed> {
  const { id, input, branch, github = '', published_url: address = '', pr_head: published } = task;
  if (!validRepo(github) || branch === '') throw new GitHubError('target');
  const number = pullNumber(github, address);
  if (!validSha(published)) throw new GitHubError('unrecorded');

  const pull = await queryPull(gh, github, number, signal);
  const url = pullUrl(github, number);
  if (pull.number !== number || typeof pull.url !== 'string') throw new GitHubError('unavailable');
  // GitHub leads a former name to the renamed or transferred repository.
  if (!sameUrl(pull.url, url)) throw new GitHubError('renamed', url);
  const head = readSha(pull.headRefOid);
  const state = states.get(pull.state);
  if (state === undefined) throw new GitHubError('unavailable');
  const { headRepository: from } = pull;
  const unchanged =
    head === published &&
    pull.baseRefName === branch &&
    pull.headRefName === headBranch({ id, issue: input.issue ?? 0 }) &&
    // Anyone can use the same branch name in a fork. The fork is null after it was deleted.
    from !== null &&
    sameUrl(fields(from).url, githubSite(github).url);

  const { posts, complete } = readPosts(pull, github, head);
  const verified = await verifyAuthors(gh, github, posts, task.pr_feed, signal);
  return {
    head,
    status: unchanged ? state : 'changed',
    ...(!unchanged && state === 'merged' && { foreign_merge: true as const }),
    draft: pull.isDraft === true,
    ci: readChecks(pull.commits, head),
    comments: posts.map(({ comment }) => comment),
    partial: !complete || !verified,
  };
}

async function queryPull(gh: Gh, github: string, number: number, signal?: AbortSignal): Promise<Fields> {
  const [owner, name] = githubSite(github).name.split('/');
  const ask = async (ci: boolean): Promise<Fields> => {
    const payload = { query: feedQuery, variables: { owner, name, number, ci } };
    const reply = fields(await callApi(gh, endpoint(github, 'graphql'), signal, payload));
    // Such an answer can lack posts and look like a pull request without them.
    if (reply.errors !== undefined) throw new GitHubError('unavailable');
    return fields(fields(fields(reply.data).repository).pullRequest);
  };
  try {
    return await ask(true);
  } catch (error) {
    if (signal?.aborted || !(error instanceof GitHubError)) throw error;
    // Some logins may read everything except the checks. GitHub then fails the whole request.
    return ask(false);
  }
}

/** `none` only says that nothing has reported yet, which can still happen after a push. */
function readChecks(commits: unknown, head: string): PullFeed['ci'] {
  if (commits === undefined) return 'unknown';
  const [latest] = items(fields(commits).nodes);
  if (latest === undefined) return 'unknown';
  const { oid, statusCheckRollup: rollup } = fields(latest.commit);
  // The checks of another commit say nothing about this one.
  if (oid !== head) return 'unknown';
  return rollup === null ? 'none' : (ciStates.get(fields(rollup).state) ?? 'unknown');
}

/**
 * Collects the posts in the order of GitHub. What people have resolved, hidden or
 * dismissed asks for nothing any more, so it is left out. So is what this login has
 * written but not submitted yet, because GitHub shows that to nobody else.
 *
 * A request for changes ends as well once its author has approved. Its comments on
 * lines stay until people resolve them, because GitHub keeps them open too.
 */
function readPosts(pull: Fields, github: string, head: string): { posts: Post[]; complete: boolean } {
  const comments = readNewest(pull.comments);
  const reviews = readNewest(pull.reviews);
  const threads = readNewest(pull.reviewThreads);
  let complete = comments.complete && reviews.complete && threads.complete;
  const posts: Post[] = [];
  for (const node of comments.nodes) {
    if (node.isMinimized !== true) posts.push(readPost(github, 'comment', node));
  }
  const approvals = readApprovals(reviews.nodes);
  for (const node of reviews.nodes) {
    const { state, body, commit } = node;
    const approved = state === 'CHANGES_REQUESTED' ? approvedSince(node, approvals) : undefined;
    const requested = state === 'CHANGES_REQUESTED' && approved === undefined;
    // Without a text, it is a bare approval or only holds the comments on lines.
    if (state === 'PENDING' || isWithdrawn(node) || (body === '' && !requested)) continue;
    // The approval has settled the text too. After an edit since then, it is an ordinary one.
    if (approved !== undefined && Date.parse(writtenAt(node)) < approved) continue;
    const details = { ...versionOf(commit), ...(requested && { request_changes: true as const }) };
    posts.push(readPost(github, 'review', node, details));
  }
  for (const thread of threads.nodes) {
    if (thread.isResolved === true) continue;
    const replies = readNewest(thread.comments);
    complete &&= replies.complete;
    const place = placeOf(thread);
    const moved = thread.isOutdated === true && { outdated: true as const };
    for (const node of replies.nodes) {
      const { isMinimized, originalCommit, pullRequestReview, replyTo, state } = node;
      const review = pullRequestReview === null ? undefined : fields(pullRequestReview);
      if (isMinimized === true || state === 'PENDING' || (review && isWithdrawn(review))) continue;
      // A reply can repeat the commit of an older thread. It is only taken as written
      // about the present version, after any change of the place, if its review says so.
      const current = replyTo !== null && review !== undefined && versionOf(review.commit).head === head;
      const version = current ? { head } : { ...versionOf(originalCommit), ...moved };
      posts.push(readPost(github, 'line', node, { ...version, ...place }));
    }
  }
  return { posts, complete };
}

/** Whether people have taken a review back. That includes its comments on lines. */
function isWithdrawn({ isMinimized, state }: Fields): boolean {
  return isMinimized === true || state === 'DISMISSED';
}

/**
 * When each account has last approved. This only ends what the same person has
 * requested before, and it approves nothing here. An approval that was hidden or
 * dismissed, or that GitHub does not describe in full, ends nothing.
 */
function readApprovals(reviews: readonly Fields[]): ReadonlyMap<number, number> {
  const approvals = new Map<number, number>();
  for (const node of reviews) {
    if (node.state !== 'APPROVED' || node.isMinimized !== false) continue;
    const { person } = readAuthor(node.author);
    const sent = sentAt(node);
    if (person !== undefined && sent > (approvals.get(person.id) ?? 0)) approvals.set(person.id, sent);
  }
  return approvals;
}

/** When the author of a review has last approved, if that was after the review. */
function approvedSince(node: Fields, approvals: ReadonlyMap<number, number>): number | undefined {
  const { person } = readAuthor(node.author);
  const approved = person && approvals.get(person.id);
  return approved !== undefined && approved > sentAt(node) ? approved : undefined;
}

/**
 * When a review was submitted, whatever was edited later. `NaN` if GitHub does not
 * say, so that it is neither before nor after another one.
 */
function sentAt({ publishedAt }: Fields): number {
  return typeof publishedAt === 'string' ? Date.parse(publishedAt) : Number.NaN;
}

/** The query asks for the last entries, so only older ones can be missing. */
function readNewest(value: unknown): { nodes: Fields[]; complete: boolean } {
  const { nodes, pageInfo } = fields(value);
  const { hasPreviousPage: older } = fields(pageInfo);
  if (typeof older !== 'boolean') throw new GitHubError('unavailable');
  return { nodes: items(nodes), complete: !older };
}

/**
 * The commit that a person has looked at. GitHub does not always keep it, but it
 * always has the present one. So without a commit, the post must not count for that.
 */
function versionOf(commit: unknown): Pick<PullComment, 'head' | 'outdated'> {
  return commit === null ? { outdated: true } : { head: readSha(fields(commit).oid) };
}

/** Where a thread stands in the present version. GitHub names no line once it is outdated. */
function placeOf({ path, line, diffSide }: Fields): Pick<PullComment, 'path' | 'line'> {
  return {
    path: readText(path),
    // On the left side, the number counts the lines of the base.
    ...(typeof line === 'number' && diffSide !== 'LEFT' && { line }),
  };
}

function readPost(
  github: string,
  kind: PullComment['kind'],
  node: Fields,
  details: Partial<PullComment> = {},
): Post {
  const { id, author, url } = node;
  const link = readText(url);
  if (!link.toLowerCase().startsWith(`${githubSite(github).url}/`.toLowerCase())) {
    throw new GitHubError('unavailable');
  }
  const { name, person } = readAuthor(author);
  const characters = [...readText(node.body)];
  // No worker receives more, so a longer text must not look as if it had been read.
  const long = characters.length > maxPullCommentLength;
  const comment: PullComment = {
    id: readText(id),
    kind,
    author: name,
    body: characters.slice(0, maxPullCommentLength).join(''),
    url: link,
    updated_at: writtenAt(node),
    trusted: false,
    ...details,
    ...(long && { truncated: true as const }),
  };
  return { comment, ...(person !== undefined && { person }) };
}

function readAuthor(author: unknown): { name: string; person?: Person } {
  // The name that GitHub shows in place of a deleted account.
  if (author === null) return { name: 'ghost' };
  const { __typename: kind, login, databaseId: id } = fields(author);
  const name = readText(login);
  if (kind !== 'User') return { name };
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new GitHubError('unavailable');
  return { name, person: { id, login: name } };
}

/**
 * When the text was sent or last edited. The time of the last update is not used,
 * because it does not promise an edit, and a post must not look new without one.
 */
function writtenAt({ createdAt, publishedAt, lastEditedAt }: Fields): string {
  // GitHub gives all of them in the same format and in UTC.
  const times = [publishedAt, lastEditedAt].filter((time) => typeof time === 'string');
  const latest = [readText(createdAt), ...times].sort().at(-1) ?? '';
  if (Number.isNaN(Date.parse(latest))) throw new GitHubError('unavailable');
  return latest;
}

function readText(value: unknown): string {
  if (typeof value !== 'string') throw new GitHubError('unavailable');
  return value;
}

/**
 * Marks the posts of people who may write to the repository. Returns whether all
 * others are known not to be allowed to.
 *
 * A post is checked when it appears and after each edit. In between, it keeps what
 * GitHub has answered, so a quiet pull request costs no request here, and several
 * looks get through any number of people. A newer answer about the same person
 * counts for all of the posts, because the permission may have changed.
 */
async function verifyAuthors(
  gh: Gh,
  github: string,
  posts: readonly Post[],
  earlier: PullFeed | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  const known = new Map((earlier?.comments ?? []).map((comment) => [comment.id, comment]));
  const kept = new Map<PullComment, boolean>();
  const open = new Map<number, Person>();
  const failed = new Set<number>();
  for (const { comment, person } of posts) {
    if (person === undefined) continue;
    const before = known.get(comment.id);
    if (before?.permission === 'failed') failed.add(person.id);
    const answered = before !== undefined && (before.trusted || before.permission === 'refused');
    if (answered && isSame(before, comment)) kept.set(comment, before.trusted);
    else open.set(person.id, person);
  }

  // Whoever has failed before comes last, and so does not keep the others from an answer.
  const waiting = [...open.values()].sort((a, b) => Number(failed.has(a.id)) - Number(failed.has(b.id)));
  const answers = new Map<number, boolean>();
  for (const person of waiting.slice(0, maxLookups)) {
    try {
      answers.set(person.id, await mayWrite(gh, github, person, signal));
    } catch (error) {
      if (signal?.aborted || !(error instanceof GitHubError)) throw error;
      failed.add(person.id);
      // Further requests would only add to a limit that may be the cause.
      break;
    }
  }

  for (const { comment, person } of posts) {
    if (person === undefined) continue;
    const answer = answers.get(person.id) ?? kept.get(comment);
    comment.trusted = answer === true;
    if (answer === false) comment.permission = 'refused';
    else if (answer === undefined && failed.has(person.id)) comment.permission = 'failed';
  }
  return answers.size === open.size;
}

function isSame(before: PullComment, now: PullComment): boolean {
  return before.author === now.author && before.updated_at === now.updated_at && before.body === now.body;
}

/** GitHub reports the role `maintain` as `write` here, and `triage` as `read`. */
async function mayWrite(gh: Gh, github: string, person: Person, signal?: AbortSignal): Promise<boolean> {
  const { id, login } = person;
  const path = repoRoute(github, `/collaborators/${encodeURIComponent(login)}/permission`);
  const { permission, user } = fields(await callApi(gh, path, signal));
  if (typeof permission !== 'string') throw new GitHubError('unavailable');
  if (permission !== 'admin' && permission !== 'write') return false;
  const { id: found, type } = fields(user);
  // The login may belong to someone else by now.
  if (found !== id) throw new GitHubError('unavailable');
  return type === 'User';
}
