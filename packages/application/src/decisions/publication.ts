import { confirmLinked } from '../bundles/fence.js';
import { digest } from '@sacty/contracts/digest';
import { evidence } from '../evidence.js';
import { type EventDraft, isStoreError } from '@sacty/contracts/store';
import type { Creator, Pinned, PullFeed, PullRequestStatus, Task, Version } from '@sacty/contracts/task';
import { caption } from '@sacty/domain/behavior';
import { runningSettings } from '@sacty/domain/project';
import { versionAuthor } from '@sacty/domain/switching';
import { currentBehavior, orchestrated, publishesItself, withdrawals } from '@sacty/domain/task';

import { ApplicationError, callPort, isApplicationError } from '../errors.js';
import type { Purpose } from '../outputs.js';
import { confirmWithoutAgents } from '../permission.js';
import { publicationFailure, type GitHub, type PublicationFailure, type Release } from '../ports.js';
import { confirmedVersion, confirmHandover, publishedVersion } from '../release.js';
import { requireSeparate, reservedRepositories } from '../separation.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { clear } from './operation.js';

type PublicationDependencies = Pick<Dependencies, 'tasks' | 'settings' | 'execution' | 'github' | 'now'>;

type Inspect = NonNullable<GitHub['inspectPullRequest']>;
type Found = Awaited<ReturnType<Inspect>>;
type Confirmed = Omit<Release, 'task'>;

/** What the settings in force still permit for a version, and the call that stays within it. */
interface Call {
  release: Confirmed;
  send: GitHub['publish'];
}

/** Longer than one publication can take, so that two of them never run at once. */
export const reconcileAfter = 180_000;
const publishTimeout = 150_000;
/**
 * Longer than a publisher elsewhere can keep running after this process has given
 * up on it. The time alone proves nothing. It only makes a later look at GitHub
 * count for the earlier call as well.
 */
const settledAfter = 600_000;

const unconfirmed =
  'GitHub に公開できたかを確認できません。接続と権限を確認してから照合してください。作成済みの PR があれば、それを使います';
const unsettled =
  'この依頼の PR は見つかりませんが、前の公開処理がこれから作成する可能性があります。新しい依頼は作らず、権限と基準ブランチを確認し、結果が分からなくなった公開から 10 分以上あけて照合してください';
const unsettledRevision =
  'この依頼の PR に今回の修正は見つかりませんが、前の公開処理がこれから反映する可能性があります。新しい依頼は作らず、権限と PR の状態を確認し、結果が分からなくなった公開から 10 分以上あけて照合してください';
const notStarted =
  '今回は公開を始められませんでした。前の公開の結果はまだ分かりません。新しい依頼は作らず、接続と権限を復旧してから照合してください。Manager から公開する場合は、起動時の -publish と公開先の登録も確認してください';
const absent =
  '検証済みの差分は GitHub の PR に見つかりませんでした。書き込みに必要な許可が現在の運用設定にないため、照合だけを行い、何も書き込んでいません。運用者が許可を戻してから公開するか、検証済みの差分をパッチとして受け取れます。専用ブランチが残っている場合があります';
const uninspectable =
  'この起動方法では PR の状態を照合できないため、PR を作成しません。管理者に起動の構成を確認してください';
const unrevisable =
  'PR が発行した版のまま開いていることを確認できないため、修正を始めていません。照合して、マージ、クローズ、内容の変更がないかを確かめてください';
const undrafted =
  'PR の下書き（ドラフト）が解除されているため、修正を始めていません。続けるなら、GitHub で PR を下書きに戻してから、もう一度修正を依頼してください';

/** What a look at the pull request has shown, and what that means for the approval. */
const findings: Readonly<Record<PullRequestStatus, string>> = {
  open: 'PR は発行した版のままです。差分の承認は、GitHub でのマージを待っています',
  closed: 'PR はマージされずに閉じられています。差分は承認されていません',
  changed: 'PR の内容が、検証して発行した版と異なります。この PR のマージは、発行した版の承認に数えません',
  merged: '発行した版のマージを確認し、差分の承認として記録しました。照合した人がマージした人とは限りません',
};
const mergedUnattended =
  '発行した版のマージを自動の照合で確認し、差分の承認として記録しました。マージした人は GitHub で確認してください';
/** Nobody may be led to a merge that a person has spoken against. */
const openThoughStopped =
  'PR は発行した版のままです。この版か参照元の引き継ぎが停止中のため、マージしないでください。不要なら GitHub で PR を閉じてください。使う場合は、停止の理由を確かめ、引き継ぎを再開してから判断してください';
const mergedThoughStopped = 'この版か参照元の引き継ぎは停止中のままで、マージでは再開しません';

/**
 * Publishes the confirmed version as a draft, or finds out what an interrupted
 * publication has done. The adapter compares existing work and never replaces
 * it, so both are the same call. A person has approved the version, except with
 * `pr_first`, where the merge on GitHub is the approval. With `pr_previous`, the
 * version goes to the pull request that the task already has, and to no other.
 *
 * The intention is stored first. Of several calls for the same revision, only
 * the one that stores it reaches GitHub, whoever makes them. An uncertain
 * outcome keeps the task in the publishing state, where only a reconciliation
 * is possible. Once the permission is withdrawn, that only looks at GitHub. The
 * outcome belongs to whoever made this call, not to the person who approved the
 * version. Without `by`, it is the scheduler.
 */
export async function publish(
  deps: PublicationDependencies,
  stored: StoredTask,
  by: Creator | undefined,
  signal?: AbortSignal,
): Promise<Task> {
  const { tasks, github, now } = deps;
  const { task } = stored;
  const first = task.pr_first === true;
  requireFinished(task, now());
  const { release, send } = await confirmCall(deps, task, signal);

  const started = now();
  const intention = structuredClone(task);
  intention.state = 'publishing';
  intention.action_at = started;
  clear(intention, 'problem');
  const claimed = await tasks.save(stored, intention, {
    event: {
      kind: 'publishing',
      detail: `${first ? '検証' : '承認'}済みの差分と公開先を照合しています`,
    },
    by,
  });

  const next = structuredClone(claimed.task);
  const sent: Release = { ...release, task: claimed.task };
  const limit = deadline(signal);
  let url: string;
  try {
    url = await send(sent, limit);
    if (url === '' || !continues(task, url)) throw new Error(unconfirmed);
  } catch (error) {
    // The outcome is stored even if the person has disconnected by now.
    const failure = publicationFailure(error);
    const refusal = refusalOf(error, task, started);
    // Nobody has approved the version here if the approval belongs to GitHub.
    const held = first ? 'ready' : 'approved';
    next.state = refusal === undefined ? 'publishing' : held;
    next.problem =
      refusal === undefined
        ? { code: 'publish_unconfirmed', message: openAdvice(failure, task) }
        : { code: failure === 'overtaken' ? 'previous_merged' : 'publish', message: refusal };
    // This call has ended without a draft. The wait for the earlier one must not start again.
    if (refusal === undefined && failure !== 'unknown') next.action_at = task.action_at;
    const { message } = next.problem;
    const kind = refusal === undefined ? 'publish_unconfirmed' : 'publish_failed';
    await tasks.save(claimed, next, { event: { kind, detail: message }, by });
    throw new ApplicationError('external', message, { cause: error });
  }
  next.state = 'published';
  next.published_url ??= url;
  let event: EventDraft = { kind: 'published', detail: 'ドラフト PR を確認しました' };
  if (first) {
    try {
      event = describe('published', note(next, await inspector(github)(sent, url, limit)));
    } catch {
      // The pull request is there all the same. A reconciliation looks at it again.
      event.detail = 'PR を確認しましたが、今の状態と先端は未確認です。照合してください';
    }
  }
  const objects =
    task.published_url === undefined ? [evidence(`pull-owner/${digest(url.toLowerCase())}`, next.id)] : [];
  return (await tasks.save(claimed, next, { event, by, objects })).task;
}

/**
 * Publishes a task that does not wait for a person. What keeps it from that is
 * stored with the task, so the scheduler never repeats a failure on its own. It
 * only rejects for a reason that says nothing about the task, or with the
 * `conflict` of a person who was faster.
 */
export async function publishUnattended(
  deps: PublicationDependencies,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const { tasks } = deps;
  const stored = await tasks.get(id);
  // A person may have acted since the scheduler has seen it.
  if (!publishesItself(stored.task)) return;
  const settings = await callPort(() => deps.settings(signal), signal);
  try {
    await publish({ ...deps, settings: async () => settings }, stored, undefined, signal);
  } catch (error) {
    signal.throwIfAborted();
    // Like the result of an attempt, this must not stop the other tasks.
    if (isStoreError(error, 'too_large')) return;
    if (!isApplicationError(error)) throw error;
    // Once GitHub has been called, `publish` has stored the outcome itself.
    if ((await tasks.get(id)).task.revision !== stored.task.revision) return;
    const { message } = error;
    const next = structuredClone(stored.task);
    next.problem = { code: 'publish', message };
    await tasks.save(stored, next, { event: { kind: 'publish_failed', detail: message } });
  }
}

/**
 * Notes what has become of a published pull request. It writes nothing to GitHub.
 * Only the merge of the published version counts as the approval, and no review
 * does. If GitHub gives no clear answer, the task stays as it is.
 *
 * It also goes on after a person has stopped the version or a source of it, because
 * that does not undo what happens on GitHub. The stop stays, whatever this finds.
 *
 * Without `by`, it is the scheduler. Its looks have a kind of their own, because
 * the history takes `pr_checked` for the operation of a person.
 *
 * Such a look can bring the `feed` that it has just read. It decides nothing here. It
 * is stored in the same change if it shows the same commit in the same state, because
 * nobody looks again after a merge. Otherwise the reading before it stays.
 */
export async function followUp(
  deps: PublicationDependencies,
  stored: StoredTask,
  by: Creator | undefined,
  signal?: AbortSignal,
  feed?: PullFeed,
): Promise<StoredTask> {
  const { task } = stored;
  const { found, stopped } = await look(deps, task, 'look', signal);

  const next = structuredClone(task);
  const status = note(next, found);
  // Looking twice is no news.
  if (status === task.pr_status && next.pr_head === task.pr_head && next.foreign_merge === task.foreign_merge)
    return stored;
  signal?.throwIfAborted();
  const event = describe(by === undefined ? 'pr_watched' : 'pr_checked', status);
  if (by === undefined && status === 'merged') event.detail = mergedUnattended;
  if (stopped && status === 'open') event.detail = openThoughStopped;
  if (stopped && status === 'merged') event.detail += `。${mergedThoughStopped}`;
  const agrees = status !== 'changed' && feed?.status === status && feed.head === next.pr_head;
  if (agrees) {
    try {
      return await deps.tasks.save(stored, { ...next, pr_feed: feed }, { event, by });
    } catch (error) {
      // Anyone can write long posts. They must not keep a merge from being noted.
      if (!isStoreError(error, 'too_large')) throw error;
      signal?.throwIfAborted();
    }
  }
  return deps.tasks.save(stored, next, { event, by });
}

/**
 * Call it right before a published version is revised, with settings that
 * `confirmPermission` has returned: the revision is published without another
 * approval, and a look alone needs less than that. It rejects unless the pull
 * request is an open draft and still ends with the published commit, because
 * GitHub would not get the revision otherwise. It also rejects, with `sharing`, if a
 * person has stopped the version or a source of it. This stores nothing: `followUp`
 * notes what has become of the pull request.
 */
export async function confirmRevisable(
  deps: PublicationDependencies,
  task: Task,
  signal?: AbortSignal,
): Promise<void> {
  const { head, status, draft } = (await look(deps, task, 'use', signal)).found;
  if (status !== 'open' || head !== task.pr_head) throw new ApplicationError('action', unrevisable);
  if (!draft) throw new ApplicationError('action', undrafted);
}

/**
 * Reads the pull request of a published version, once the version itself is
 * confirmed. This runs and writes nothing, so another environment or check does not
 * hide a merge. Whoever goes on from here has to confirm the permission for that, and
 * reads it for a `use`.
 */
async function look(
  deps: PublicationDependencies,
  task: Task,
  purpose: Purpose,
  signal: AbortSignal | undefined,
): Promise<{ found: Found; stopped: boolean }> {
  const { pr_first: first, published_url: url } = task;
  if (first !== true || url === undefined) throw new ApplicationError('action');
  const inspect = inspector(deps.github);
  const { release, stopped } = await confirmReading(deps, task, purpose, signal);
  const found = await callPort(() => inspect({ ...release, task }, url, deadline(signal)), signal);
  return { found, stopped };
}

/** Whether an address fits a task that may already have a pull request. GitHub ignores the case of a name. */
function continues({ published_url: known = '' }: Task, url: string): boolean {
  return known === '' || url.toLowerCase() === known.toLowerCase();
}

/** Without it, nobody could tell the merge of this version from any other, so no draft may be created. */
function inspector(github: GitHub): Inspect {
  if (github.inspectPullRequest === undefined) throw new ApplicationError('external', uninspectable);
  return github.inspectPullRequest.bind(github);
}

/** The commit that was published stays on record. Any other one is another version, even if it is merged. */
function note(next: Task, { head, status, foreign_merge }: Found): PullRequestStatus {
  const { pr_head: published = head } = next;
  const current = head === published ? status : 'changed';
  next.pr_status = current;
  if (current === 'changed' && (foreign_merge || status === 'merged')) next.foreign_merge = head;
  if (current !== 'changed') next.pr_head = head;
  return current;
}

function describe(kind: string, status: PullRequestStatus): EventDraft {
  return { kind: status === 'merged' ? 'merged' : kind, detail: findings[status] };
}

/**
 * Decides with one reading of the settings whether a call may write. A withdrawn
 * permission ends every write. An interrupted publication can still be looked up
 * where the merge is the approval, as long as its repository may be read.
 */
async function confirmCall(
  deps: PublicationDependencies,
  task: Task,
  signal: AbortSignal | undefined,
): Promise<Call> {
  const { github } = deps;
  const settings = await callPort(() => deps.settings(signal), signal);
  const current = { ...deps, settings: async () => settings };
  try {
    const release = await confirmRelease(current, task, signal);
    return { release, send: (sent, limit) => github.publish(sent, limit) };
  } catch (error) {
    const linked = task.member?.role === 'change';
    const interrupted = (task.pr_first === true || linked) && task.state === 'publishing';
    const find = github.findPullRequest?.bind(github);
    const denied = isApplicationError(error, 'scope') || (linked && isApplicationError(error, 'sharing'));
    if (!interrupted || !find || !denied) throw error;
    // Nobody knows whether it is published, and a stopped version must not become so.
    const { release } = await confirmReading(current, task, linked ? 'look' : 'use', signal);
    return {
      release,
      async send(sent, limit) {
        const url = await find(sent, limit);
        if (url !== undefined) return url;
        // Like a refused call, this one has created nothing and has seen nothing on GitHub.
        throw Object.assign(new Error(absent), { code: 'refused' });
      },
    };
  }
}

/**
 * Confirms the source of a version and its evidence. That permits a look at GitHub and
 * no write. Only for a `look`, the version can be one that a person has `stopped`.
 */
async function confirmReading(
  deps: PublicationDependencies,
  task: Task,
  purpose: Purpose,
  signal: AbortSignal | undefined,
): Promise<{ release: Confirmed; stopped: boolean }> {
  const { tasks } = deps;
  const settings = await confirmHandover(deps, task, signal);
  const current = { tasks, settings: async () => settings };
  const { stopped, version } =
    purpose === 'look'
      ? await publishedVersion(current, task, signal)
      : { stopped: false, version: await confirmedVersion(current, task, signal) };
  const release = compose(task, await tasks.pinned(task), version);
  signal?.throwIfAborted();
  return { release, stopped };
}

/**
 * Confirms the permission to publish, the version and its evidence with the settings
 * in force. The method that was fixed at intake does not replace the permission: the
 * project still has to be registered with the same repository, and its Git permitted.
 */
export async function confirmRelease(
  deps: PublicationDependencies,
  task: Task,
  signal: AbortSignal | undefined,
): Promise<Confirmed> {
  const { tasks, github } = deps;
  await confirmLinked(deps, task, signal);
  if (task.pr_first === true) inspector(github);
  const pinned = await tasks.pinned(task);
  const settings = await confirmWithoutAgents(deps, task, pinned, signal);
  const version = await confirmedVersion({ tasks, settings: async () => settings }, task, signal);
  // An interrupted call may have left a draft before the repository was registered. Only
  // GitHub knows, so a reconciliation looks there, and the adapter creates nothing new.
  if (task.state !== 'publishing') requireSeparate(version, task, pinned, settings);
  const release = await prepare(deps, task, pinned, version);
  const reserved = reservedRepositories(version, task, pinned, settings);
  if (reserved.length > 0) release.reserved = reserved;
  signal?.throwIfAborted();
  return release;
}

/** Without a stored outcome, the publication may still be running in another process. */
function requireFinished({ state, problem, action_at: started = 0 }: Task, time: number): void {
  if (state !== 'publishing' || problem !== undefined || time - started >= reconcileAfter) return;
  throw new ApplicationError('action', '公開処理の実行中です。開始から3分後に再照合できます');
}

/** Everything that can fail without a trace on GitHub happens here, before the intention is stored. */
async function prepare(
  { execution }: PublicationDependencies,
  task: Task,
  pinned: Pinned,
  version: Version,
): Promise<Confirmed> {
  const release = compose(task, pinned, version);
  if (task.remote_source === true || release.project.source === 'github') {
    // The login must not reach other content that the name of the image refers to by now.
    const { backend } = runningSettings(task, pinned);
    release.publisher = await callPort(async () => execution.publisher(backend));
  }
  return release;
}

/** Describes the version for GitHub. Without a publisher, that is enough to look for it. */
function compose(task: Task, pinned: Pinned, version: Version): Confirmed {
  const { project } = pinned;
  const target = task.github ?? '';
  if (target === '' || project.github !== target || project.branch !== task.branch || version.patch === '') {
    throw new ApplicationError('not_ready');
  }
  const release: Confirmed = { project, version, author: versionAuthor(task, pinned) };
  const record = task.decisions?.at(-1);
  if (orchestrated(task) && record !== undefined) {
    const behavior = currentBehavior(task);
    release.ruling = {
      record,
      withdrawals: withdrawals(task).length,
      comparison: behavior && caption(behavior),
    };
  }
  return release;
}

function deadline(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(publishTimeout);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

/** What to do while a draft may exist. A failure of this call alone does not settle an earlier one. */
function openAdvice(failure: PublicationFailure, { pr_previous: previous }: Task): string {
  if (failure === 'refused') return previous === undefined ? unsettled : unsettledRevision;
  return failure === 'unwritten' ? notStarted : unconfirmed;
}

/**
 * The explanation of a definite failure. Undefined if a draft may exist or can
 * still appear, also from an earlier call whose outcome is unknown.
 */
function refusalOf(
  error: unknown,
  { state, action_at: previous = 0 }: Task,
  started: number,
): string | undefined {
  const failure = publicationFailure(error);
  if (failure === 'unknown' || !(error instanceof Error)) return undefined;
  // A merged pull request takes nothing more, also not from an earlier call.
  const final = failure === 'blocked' || failure === 'overtaken';
  if (!final && state === 'publishing') {
    // Only a look at GitHub after the end of the earlier call accounts for that call.
    if (failure === 'unwritten' || started - previous < settledAfter) return undefined;
  }
  return error.message;
}
