import type { Creator, Pinned, Task, Version } from '@sacty/contracts/task';
import { caption } from '@sacty/domain/behavior';
import { runningSettings } from '@sacty/domain/project';
import { versionAuthor } from '@sacty/domain/switching';
import { currentBehavior, orchestrated, withdrawals } from '@sacty/domain/task';

import { ApplicationError, callPort } from '../errors.js';
import { confirmWithoutAgents } from '../permission.js';
import { publicationFailure, type PublicationFailure, type Release } from '../ports.js';
import { confirmedVersion } from '../release.js';
import { requireSeparate, reservedRepositories } from '../separation.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { clear } from './operation.js';

type PublicationDependencies = Pick<Dependencies, 'tasks' | 'settings' | 'execution' | 'github' | 'now'>;

/** Longer than one publication can take, so that two of them never run at once. */
const reconcileAfter = 180_000;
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
const notStarted =
  '今回は公開を始められませんでした。前の公開の結果はまだ分かりません。新しい依頼は作らず、接続と権限を復旧してから照合してください。Manager から公開する場合は、起動時の -publish と公開先の登録も確認してください';

/**
 * Publishes the approved version as a draft, or finds out what an interrupted
 * publication has done. The adapter compares existing work and never replaces
 * it, so both are the same call.
 *
 * The intention is stored first. An uncertain outcome keeps the task in the
 * publishing state, where only a reconciliation is possible. The outcome belongs
 * to whoever made this call, not to the person who approved the version.
 */
export async function publish(
  deps: PublicationDependencies,
  stored: StoredTask,
  by: Creator,
  signal?: AbortSignal,
): Promise<Task> {
  const { tasks, github, now } = deps;
  const { task } = stored;
  requireFinished(task, now());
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

  const started = now();
  const intention = structuredClone(task);
  intention.state = 'publishing';
  intention.action_at = started;
  clear(intention, 'problem');
  const claimed = await tasks.save(stored, intention, {
    event: { kind: 'publishing', detail: '承認済みの差分と公開先を照合しています' },
    by,
  });

  const next = structuredClone(claimed.task);
  let url: string;
  try {
    url = await github.publish({ ...release, task: claimed.task }, deadline(signal));
    if (url === '') throw new Error(unconfirmed);
  } catch (error) {
    // The outcome is stored even if the person has disconnected by now.
    const failure = publicationFailure(error);
    const refusal = refusalOf(error, task, started);
    next.state = refusal === undefined ? 'publishing' : 'approved';
    next.problem =
      refusal === undefined
        ? { code: 'publish_unconfirmed', message: openAdvice(failure) }
        : { code: 'publish', message: refusal };
    // This call has ended without a draft. The wait for the earlier one must not start again.
    if (refusal === undefined && failure !== 'unknown') next.action_at = task.action_at;
    const { message } = next.problem;
    const kind = refusal === undefined ? 'publish_unconfirmed' : 'publish_failed';
    await tasks.save(claimed, next, { event: { kind, detail: message }, by });
    throw new ApplicationError('external', message, { cause: error });
  }
  next.state = 'published';
  next.published_url = url;
  const event = { kind: 'published', detail: 'ドラフト PR を確認しました' };
  return (await tasks.save(claimed, next, { event, by })).task;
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
): Promise<Omit<Release, 'task'>> {
  // The login must not reach other content that the name of the image refers to by now.
  const { project, backend } = runningSettings(task, pinned);
  const target = task.github ?? '';
  if (target === '' || project.github !== target || project.branch !== task.branch || version.patch === '') {
    throw new ApplicationError('not_ready');
  }
  const release: Omit<Release, 'task'> = { project, version, author: versionAuthor(task, pinned) };
  const record = task.decisions?.at(-1);
  if (orchestrated(task) && record !== undefined) {
    const behavior = currentBehavior(task);
    release.ruling = {
      record,
      withdrawals: withdrawals(task).length,
      comparison: behavior && caption(behavior),
    };
  }
  if (task.remote_source === true || project.source === 'github') {
    release.publisher = await callPort(async () => execution.publisher(backend));
  }
  return release;
}

function deadline(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(publishTimeout);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

/** What to do while a draft may exist. A failure of this call alone does not settle an earlier one. */
function openAdvice(failure: PublicationFailure): string {
  if (failure === 'refused') return unsettled;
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
  if (failure !== 'blocked' && state === 'publishing') {
    // Only a look at GitHub after the end of the earlier call accounts for that call.
    if (failure === 'unwritten' || started - previous < settledAfter) return undefined;
  }
  return error.message;
}
