import type { PullSnapshot, ReviewAnalysis } from '@sacty/contracts/reviews';
import type { Task } from '@sacty/contracts/task';
import { applyAnalysis, reviewPass } from '@sacty/domain/reviews/assessment';
import { ApplicationError, checkInput } from '../errors.js';
import type { Tasks } from '../tasks.js';
import { finish, type Transition } from '../transitions.js';

export function reviewPacket(tasks: Tasks, task: Task): Promise<PullSnapshot> {
  const round = task.external_review?.rounds.at(-1);
  if (!round) throw new ApplicationError('snapshot');
  return tasks.read(task, `external-review/${round.snapshot}`, round.snapshot);
}
export async function acceptReviewAnalysis(
  tasks: Tasks,
  task: Task,
  analysis?: ReviewAnalysis,
): Promise<Transition> {
  if (!analysis)
    throw new ApplicationError('invalid', 'PR の観測と根拠を取得できません。指摘なしとは判断できません');
  const packet = await reviewPacket(tasks, task);
  const next = structuredClone(task),
    review = next.external_review,
    round = review?.rounds.at(-1);
  if (!review || !round) throw new ApplicationError('snapshot');
  const pass = reviewPass(round);
  const done = checkInput(() => applyAnalysis(review, packet, analysis));
  next.retries = 0;
  delete next.problem;
  return finish(next, done ? 'delivered' : 'queued', { kind: 'review_' + pass, detail: analysis.summary });
}
