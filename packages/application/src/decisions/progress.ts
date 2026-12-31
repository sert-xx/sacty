import type { Output, PullReview, Task } from '@sacty/contracts/task';
import { mergedMeanwhile, orchestrated, overtaken, repairedTrial } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { clearObservations, discardEarly, endReview, openReview, retainOwner } from '../transitions.js';
import { direct, rememberDirection } from './answers.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

/** Pauses or cancels a task. A running attempt is removed first, and only the scheduler does that. */
export function stop({ task, next, action }: Operation): Outcome {
  const review = openReview(task);
  if (review !== undefined) return stopReviewing(next, review);
  const pausing = action.kind === 'pause';
  const state = pausing ? 'paused' : 'canceled';
  const left = pausing ? '' : remainder(task);
  discardEarly(next);
  retainOwner(next);
  if (next.active === undefined) {
    next.state = state;
    return { detail: pausing ? '処理を一時停止しました' : `依頼を取り消しました${left}` };
  }
  next.state = 'stopping';
  next.after = state;
  retryNow(next);
  return { detail: `実行中の処理の停止を要求しました${left}` };
}

/**
 * Only the review after the publication ends. The pull request must stay in sight,
 * so its task is neither paused nor canceled, whichever of them was asked for.
 */
function stopReviewing(next: Task, review: PullReview): Outcome {
  const summary = '人が PR のレビューを止めました。発行した PR と版はそのままです';
  const event = { kind: 'pull_review', detail: summary };
  retainOwner(next);
  return endReview(next, { ...review, phase: 'incomplete', summary }, event).change.event;
}

/**
 * Leaves an automatic repair to a person once they have stopped the published version
 * that it goes on from. Work in progress is paused, and a verified result waits for a
 * person to publish it. Whatever waits for a person already stays as it is. `trials` are
 * those of `next` that were stopped. Returns what the event has to add.
 */
export function holdRepair(task: Task, next: Task, trials: readonly Output[]): string {
  const origin = repairedTrial(next);
  if (origin === undefined || !trials.includes(origin)) return '';
  // While an attempt is removed, only `after` tells what would follow by itself.
  const coming = next.after ?? next.state;
  if (coming === 'queued' || coming === 'running') {
    stop({ task, next, action: { kind: 'pause', revision: task.revision } });
    return '。この版からの自動修正も一時停止します。依頼を再開すると修正を続け、合格すれば同じ PR に反映します。反映しないなら依頼を取り消してください';
  }
  if (coming !== 'ready' || next.problem !== undefined) return '';
  // Without a problem, the scheduler would publish it.
  const message =
    '修正前の公開版が停止されたため、修正版を自動では PR に反映しません。差分を確かめ、反映するなら PR の更新を選んでください。反映しないなら依頼を取り消してください';
  next.problem = { code: 'publish', message };
  return `。${message}`;
}

/** Only a revision can be canceled after its pull request exists. Nothing here closes that one. */
function remainder(task: Task): string {
  if (task.published_url === undefined) return '';
  if (overtaken(task) || mergedMeanwhile(task)) {
    return '。PR は前に発行した版でマージ済みです。今回の修正版は反映されていません';
  }
  return '。作成済みの PR はそのまま残ります。不要なら GitHub で閉じてください';
}

/** Removes the environment of an attempt whose removal has failed. It never repeats the attempt. */
export function cleanUp({ next }: Operation): Outcome {
  next.state = 'cleaning';
  retryNow(next);
  return { detail: '前回の処理を再実行せず、実行環境の片付けを再開します' };
}

/** Continues with the unfinished stage, after a pause or a failure. */
export function resume({ task, next, action }: Operation): Outcome {
  enqueue(next);
  if (action.kind === 'retry') {
    clear(next, 'observer_retries');
    for (const part of next.parts ?? []) delete part.retry;
  }
  const { note = '' } = action;
  // The form sends a pending direction back unchanged. That is not a new note.
  if (note !== '' && note !== task.guidance) {
    if (orchestrated(task)) addContext(next, note);
    else direct(next, note);
  }
  return { detail: '未完了の工程から再開します' };
}

/** Every later role reads this note. It does not order a change, so it is no guidance. */
function addContext(next: Task, note: string): void {
  rememberDirection(next, '再開時の補足', note);
  if (next.stage !== 'observe' && next.stage !== 'verify' && next.stage !== 'decide') return;
  // The observers have not seen the note.
  clearObservations(next);
  if (next.stage === 'decide') next.stage = 'observe';
}

/** Does not wait for the pause that followed the last connection failure. */
function retryNow({ active }: Task): void {
  if (active === undefined) throw new ApplicationError('action');
  delete active.faults;
  delete active.not_before;
}
