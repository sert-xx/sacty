import type { Task } from '@sacty/contracts/task';
import { awaited, currentDigest, currentJudgment, decision, orchestrated, shorten } from '@sacty/domain/task';

import { ApplicationError } from '../errors.js';
import { answerKey, direct, remember, rememberDirection, settleUnmet } from './answers.js';
import { clear, enqueue, type Operation, type Outcome } from './operation.js';

const superseded = '人が修正を依頼したため、それより前の自動修正の案は使いません。';

/** Settles an open question. The version stays the same and only its judgment is repeated. */
export function answer({ task, next, action }: Operation): Outcome {
  const { note = '' } = action;
  if (task.unmet !== undefined) return continueStage(task, next, note);
  if (orchestrated(task)) {
    const question = openQuestion(task);
    if (question === undefined) throw new ApplicationError('action');
    remember(next, answerKey('decision', task), question, note);
    clear(next, 'guidance');
    next.tried = [currentDigest(task)];
    enqueue(next, 'decide');
    return { detail: '回答を受け、同じ版の総合判断だけをやり直します' };
  }

  const { questions = [] } = decision(task);
  if (questions.length === 0) throw new ApplicationError('action');
  for (const lens of questions) {
    remember(next, lens, task.reviews?.[lens]?.opinion.summary ?? '', note);
    delete next.reviews?.[lens];
  }
  enqueue(next);
  return { detail: '回答を受け、判断を保留した観点だけを確認します' };
}

/**
 * Repeats the stage that could not do its work, now with the answer. Nothing
 * that it reported counts as its outcome. If the answer is not enough, the next
 * report stops the task again, so this never repeats by itself.
 */
function continueStage(task: Task, next: Task, note: string): Outcome {
  settleUnmet(next, note);
  clear(next, 'observer_retries');
  for (const part of next.parts ?? []) delete part.retry;
  if (orchestrated(task) && task.candidate !== undefined) next.tried = [currentDigest(task)];
  enqueue(next);
  return { detail: '未実施の作業への回答を受け、止めた工程から再開します' };
}

/**
 * Orders another version, or another proposal before there is one. This is the
 * only way to go on after the automatic repairs are used up. It does not add any.
 * For a published version, call `confirmRevisable` first.
 */
export function revise({ task, next, action }: Operation): Outcome {
  const { note = '', revision_paths: paths } = action;
  if (paths !== undefined && !paths.every((path) => task.candidate?.paths.includes(path))) {
    throw new ApplicationError('invalid', '修正先は現在の差分から選択してください');
  }
  // A direction can settle an open question as well as an answer does. Without
  // the question, the author would never learn what the direction is about.
  const question = task.problem?.code === 'planning_question' ? task.problem.message : openQuestion(task);
  // The same words add nothing while the author still owes a reply to them.
  const repeated = question === undefined && note === task.guidance && awaited(task);

  if (task.candidate !== undefined) {
    const request = {
      revision: task.revision + 1,
      candidate_id: task.candidate.id,
      digest: currentDigest(task),
    };
    next.sent_back = [...(task.sent_back ?? []), request];
  }
  if (task.state === 'published') {
    // The same pull request is updated later, and only if it still ends with this commit.
    next.pr_previous = task.pr_head;
    clear(next, 'pr_head', 'pr_status');
  }
  // Both are about the version so far. The revision can bring back the same commit,
  // and a repair that was proposed before the person has decided must not start then.
  clear(next, 'pr_watch_failed');
  const { pr_review: review } = next;
  if (review?.phase === 'fix') {
    review.phase = 'attention';
    review.summary = `${superseded}${review.summary}`;
    delete review.repair;
  }
  clear(next, 'work_order', 'parts', 'amend_request', 'direct_amendment', 'revision_paths');
  if (paths !== undefined) {
    // Merged work can contain other files than the selected ones.
    clear(next, 'merge');
    next.revision_paths = paths;
  }
  direct(next, note);
  if (orchestrated(task)) {
    clear(next, 'tried', 'observer_retries');
    // People also report what they see. The heading must not turn that into an order.
    if (!repeated) rememberDirection(next, question ?? '修正の依頼', note);
  }
  // Refresh the proposal and its citations together on a continued consultation.
  if ((task.development || task.service_work) && task.state === 'proposal' && task.stage === 'respond')
    enqueue(next, 'respond');
  else enqueue(next, task.state === 'proposal' || task.stage === 'plan' ? 'plan' : 'implement');
  const selected = paths === undefined ? '' : `。修正先\u3000${shorten(paths.join('、'), 240)}`;
  return { detail: `修正を依頼しました${selected}` };
}

function openQuestion(task: Task): string | undefined {
  const judgment = currentJudgment(task);
  return judgment?.verdict === 'unsure' ? judgment.action : undefined;
}
