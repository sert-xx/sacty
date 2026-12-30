import { OutputKind, State, type Task } from '@sacty/contracts/task';
import { latest, orchestrated } from '@sacty/domain/task';

import { creatorLabel } from '../extra/output.js';

const maxBrief = 140;
const maxExcerpt = 360;

/**
 * Whether the reply to a publication was lost, so that a draft may exist. A
 * publication that still runs has the same state, but no recorded problem.
 */
export function publishUnconfirmed({ state, problem }: Task): boolean {
  return state === State.publishing && problem?.code === 'publish_unconfirmed';
}

/** The state, together with what keeps a person from relying on it. */
export function taskStatus(task: Task): string {
  if (publishUnconfirmed(task)) return `${task.state}（公開の結果が未確認）`;
  const output = latest(task);
  const deliverable = task.state === State.ready || task.state === State.approved;
  const held = deliverable && output?.kind === OutputKind.trial && output.withdrawn === true;
  return held ? `${task.state}（納品停止中）` : task.state;
}

export function creatorName({ created_by: creator }: Pick<Task, 'created_by'>): string {
  return creator === undefined ? '記録なし' : creatorLabel(creator);
}

/** Tells the opinion of an agent from the exit status of a command. */
export function reviewLabel(task: Task): string {
  if (orchestrated(task)) return task.demo ? 'デモの総合判断' : 'AI の総合判断';
  return task.demo ? 'デモのレビュー' : 'AI レビュー';
}

/** One line that fits the overview. The full text stays in the JSON. */
export function brief(text: string): string {
  const characters = [...oneLine(text)];
  return characters.length > maxBrief ? `${characters.slice(0, maxBrief - 1).join('')}…` : characters.join('');
}

/** A test runner often names the suite first and gives the cause at the end. */
export function excerpt(output: string): string {
  const short = [...output].length <= maxExcerpt && output.split('\n').length <= 6;
  if (short) return output;
  const characters = [...oneLine(output)];
  if (characters.length <= maxExcerpt) return characters.join('');
  return `${characters.slice(0, 120).join('')} … ${characters.slice(-230).join('')}`;
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}
