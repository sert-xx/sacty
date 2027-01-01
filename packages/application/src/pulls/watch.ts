import { isStoreError } from '@sacty/contracts/store';
import type { PullFeed, Task } from '@sacty/contracts/task';
import { versionAuthor } from '@sacty/domain/switching';

import { followUp } from '../decisions/publication.js';
import type { EngineDependencies } from '../engine/turn.js';
import { callPort, describeFailure } from '../errors.js';
import { publicationFailure, type GitHub, type Release } from '../ports.js';
import { confirmHandover } from '../release.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { currentVersion } from '../versions.js';
import { considerPull } from './cycle.js';
import { failsAlone, isWatched } from './rounds.js';

/** What the care for a published pull request needs. */
export type PullDependencies = EngineDependencies & Pick<Dependencies, 'github'>;

/** One slow answer must not keep the other pull requests waiting for long. In milliseconds. */
const readTimeout = 60_000;

const checks: Readonly<Record<PullFeed['ci'], string>> = {
  none: 'CI はありません',
  pending: 'CI は実行中です',
  success: 'CI は成功しています',
  failure: 'CI は失敗しています',
  unknown: 'CI の結果は確認できません',
};

const mergedBehind =
  '前に発行した版の PR がマージ済みです。途中の修正は PR に反映しておらず、承認も納品もされていません。停止した理由と、これまでの回答や指示はそのままです。自動では再開しません。再開しても、この PR には反映できません';

/**
 * Looks at the pull request of a published task without a person. Call it only
 * within the lease of the store. It writes nothing to GitHub, and it does not even
 * read there unless the settings in force still permit the source of the change.
 *
 * The feed alone never decides what has become of the pull request. As soon as it
 * differs from what the task knows, `followUp` compares the whole version, as it
 * does for a person. The feed is only kept if it agrees with that. Only an open pull
 * request that still ends with the published commit goes on to `considerPull`, also
 * without any news. If a person has stopped the version or a source of it, the facts are
 * still noted, and `considerPull` starts nothing.
 *
 * While a revision has stopped, only the merge of the version before it counts. See
 * `lookBehind`.
 *
 * Rejects if GitHub gives no clear answer, or if anything after that fails. What the
 * task knows then stays, because that is neither an empty feed nor a success. The
 * first failure in a row is noted with the task, also an unexpected one, and so is the
 * first look after it that succeeds as a whole. An interruption, a conflict with a
 * person and a failure of the store say nothing about the pull request, so they are not.
 */
export async function watchPull(
  deps: PullDependencies,
  id: string,
  signal: AbortSignal,
  consider: typeof considerPull = considerPull,
): Promise<void> {
  const { github, tasks } = deps;
  const read = github.readPullFeed?.bind(github);
  const stored = await tasks.get(id);
  const { task } = stored;
  if (read === undefined || !isWatched(task)) return;

  const failing = task.pr_watch_failed === true;
  try {
    await look(deps, stored, read, signal, consider);
  } catch (error) {
    signal.throwIfAborted();
    if (!failing && failsAlone(error)) await noteFailure(deps, task, error, signal);
    throw error;
  }
  if (failing) await noteRecovery(deps, task, signal);
}

async function look(
  deps: PullDependencies,
  found: StoredTask,
  read: NonNullable<GitHub['readPullFeed']>,
  signal: AbortSignal,
  consider: typeof considerPull,
): Promise<void> {
  let stored = found;
  // Everything that this look compares has to be judged by the same settings.
  const settings = await confirmHandover(deps, stored.task, signal);
  if (stored.task.state !== 'published') return lookBehind(deps, stored, read, signal);
  const confirmed: PullDependencies = { ...deps, settings: async () => settings };
  if (stored.task.pr_head === undefined) {
    // Without the published commit, a feed could not tell this version from another one.
    stored = await followUp(confirmed, stored, undefined, signal);
    if (!isWatched(stored.task)) return;
  }

  const { task } = stored;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(readTimeout)]);
  const feed = await callPort(() => read(task, limit), signal);
  if (isNews(task, feed) || feed.foreign_merge)
    stored = await followUp(confirmed, stored, undefined, signal, feed);

  const { pr_head: head, pr_status: status } = stored.task;
  // A merge has already taken the feed with it, and another version never gets one.
  if (status !== 'open' && status !== 'closed') return;
  // GitHub may have changed between the two answers. The next look settles that.
  if (feed.status !== status || feed.head !== head) return;
  const kept = await keep(deps, stored, feed, signal);
  // People can still write on a closed pull request, but nothing follows from it.
  if (status === 'open') await consider(deps, kept, signal);
}

/**
 * Notes that people have merged the version before a stopped revision. The merge never
 * counts for the revision, and nothing goes on because of it. Whatever else has become
 * of the pull request is left to the publication, which compares it again.
 *
 * Unfinished work keeps the reason of its stop and its actions. A verified revision
 * that waits for its publication gets the outcome that another attempt would have.
 */
async function lookBehind(
  deps: PullDependencies,
  stored: StoredTask,
  read: NonNullable<GitHub['readPullFeed']>,
  signal: AbortSignal,
): Promise<void> {
  const { task } = stored;
  const { pr_previous: previous, state } = task;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(readTimeout)]);
  // The pull request can only have the version before, so the feed is compared with that one.
  const feed = await callPort(() => read({ ...task, pr_head: previous }, limit), signal);
  const other = feed.foreign_merge === true && feed.status === 'changed' && feed.head !== previous;
  if (!other && (feed.status !== 'merged' || feed.head !== previous)) return;

  const next = structuredClone(task);
  next.pr_feed = feed;
  if (other) next.foreign_merge = feed.head;
  let detail = other
    ? '修正前に公開した版と異なる版がマージされました。途中の修正を承認・納品した扱いにはしません'
    : mergedBehind;
  if (state === 'ready' || state === 'publishing') {
    const message = await findRefusal(deps, task, limit, signal);
    if (message === undefined) return;
    next.state = 'ready';
    next.problem = { code: 'previous_merged', message };
    detail = message;
  }
  signal.throwIfAborted();
  const change = { event: { kind: 'pr_watched', detail } };
  try {
    await deps.tasks.save(stored, next, change);
  } catch (error) {
    // Anyone can write long posts. They must not keep the merge from being noted. Only
    // the feed tells of it here, so the rest of the feed stays, marked as incomplete.
    if (!isStoreError(error, 'too_large')) throw error;
    signal.throwIfAborted();
    next.pr_feed = { ...feed, comments: [], partial: true };
    await deps.tasks.save(stored, next, change);
  }
}

/**
 * Compares a verified revision with the merged commit, and returns why the pull request
 * cannot take it any more. Undefined if that commit already has the same content, which
 * a revision can bring back. Then only the publication by a person settles it, because
 * the merge does count for this version. An earlier connection cannot compare it.
 */
async function findRefusal(
  { github, tasks }: Pick<PullDependencies, 'github' | 'tasks'>,
  task: Task,
  limit: AbortSignal,
  signal: AbortSignal,
): Promise<string | undefined> {
  const find = github.findPullRequest?.bind(github);
  if (find === undefined) return undefined;
  const pinned = await tasks.pinned(task);
  const version = await currentVersion({ tasks }, task);
  const release: Release = { task, project: pinned.project, version, author: versionAuthor(task, pinned) };
  return callPort(async () => {
    try {
      await find(release, limit);
      return undefined;
    } catch (error) {
      if (!(error instanceof Error) || publicationFailure(error) !== 'overtaken') throw error;
      return error.message;
    }
  }, signal);
}

/**
 * Marks what the task knows as outdated. The look may have stored something before it
 * failed, so this starts from the present task. If a person has moved on meanwhile,
 * the failure says nothing about what they have made of it.
 */
async function noteFailure(
  { tasks }: Pick<PullDependencies, 'tasks'>,
  looked: Task,
  error: unknown,
  signal: AbortSignal,
): Promise<void> {
  const stored = await tasks.get(looked.id);
  if (!isWatched(stored.task) || !isSameVersion(stored.task, looked)) return;
  signal.throwIfAborted();
  const next = structuredClone(stored.task);
  next.pr_watch_failed = true;
  const detail = `PR の自動確認を完了できませんでした。PR の状態、投稿、CI、レビューは、最後に確認できた時点の内容です。work の実行中は、間隔をあけて自動で確認し直します。理由: ${reasonOf(error)}`;
  try {
    await tasks.save(stored, next, { event: { kind: 'pr_watch_failed', detail } });
  } catch (conflict) {
    // A person was faster. The look has failed all the same, and the next one can note it.
    if (!isStoreError(conflict, 'conflict')) throw conflict;
  }
}

/** What follows from the look may have queued the same version again. The mark is removed there too. */
async function noteRecovery(
  { tasks }: Pick<PullDependencies, 'tasks'>,
  looked: Task,
  signal: AbortSignal,
): Promise<void> {
  const stored = await tasks.get(looked.id);
  if (stored.task.pr_watch_failed !== true || !isSameVersion(stored.task, looked)) return;
  signal.throwIfAborted();
  const next = structuredClone(stored.task);
  delete next.pr_watch_failed;
  const detail = '失敗していた PR の自動確認が、最後まで完了しました';
  await tasks.save(stored, next, { event: { kind: 'pr_watch_recovered', detail } });
}

/** By the attempt that made it, because the published commit can be unknown before a look. */
function isSameVersion({ candidate }: Task, looked: Task): boolean {
  return candidate?.id === looked.candidate?.id;
}

/** Safe to show. An unexpected error is named as such, and its text stays out of the history. */
function reasonOf(error: unknown): string {
  const { kind, message } = describeFailure(error);
  if (kind === 'timeout') return '期限までに応答を確認できませんでした';
  return kind === 'internal' ? '想定外のエラーです。続く場合は管理者に連絡してください' : message;
}

/** The commits that follow a foreign one are no news. The version is not the published one either way. */
function isNews({ pr_head: published, pr_status: known }: Task, { head, status }: PullFeed): boolean {
  return status !== known || (status !== 'changed' && head !== published);
}

/** Without a difference, nothing is stored, so that the revision that a person sees stays valid. */
async function keep(
  { tasks }: Pick<PullDependencies, 'tasks'>,
  stored: StoredTask,
  feed: PullFeed,
  signal: AbortSignal,
): Promise<StoredTask> {
  // The store encodes the task like this too, so fields without a value do not count.
  if (JSON.stringify(stored.task.pr_feed) === JSON.stringify(feed)) return stored;
  signal.throwIfAborted();
  const next = structuredClone(stored.task);
  next.pr_feed = feed;
  return tasks.save(stored, next, { event: { kind: 'pr_feed', detail: describe(feed) } });
}

/** Only counts. The text of a post is from outside and does not belong into the history. */
function describe({ ci, comments, partial }: PullFeed): string {
  const trusted = comments.filter((comment) => comment.trusted).length;
  const found = `PR の投稿 ${comments.length} 件（書き込み権限を確認できた人の投稿 ${trusted} 件）を取得しました。${checks[ci]}`;
  return partial ? `${found}。取得できていない部分があるため、ほかの投稿や検証がないとは言えません` : found;
}
