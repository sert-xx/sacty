import type { Task } from '@sacty/contracts/task';
import { orchestrated, overtaken } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { clearObservations, discardEarly, retainOwner } from '../transitions.js';
import { direct, rememberDirection } from './answers.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

/** Pauses or cancels a task. A running attempt is removed first, and only the scheduler does that. */
export function stop({ task, next, action }: Operation): Outcome {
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

/** Only a revision can be canceled after its pull request exists. Nothing here closes that one. */
function remainder(task: Task): string {
  if (task.published_url === undefined) return '';
  if (overtaken(task)) return '。PR は前に発行した版でマージ済みです。今回の修正版は反映されていません';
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
