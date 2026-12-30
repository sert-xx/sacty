import type { Answer } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { orchestrated, unmetQuestion } from '@sacty/domain/task';

const direction = 'direction';
const unfinished = 'unmet';

/** Names an entry by the revision that the person answered, so that a later one never replaces it. */
export function answerKey(kind: string, { revision }: Task): string {
  return `${kind}-${String(revision).padStart(8, '0')}`;
}

/** Keeps the question with the answer, because an answer can be as short as "yes". */
export function remember(next: Task, key: string, question: string, answer: string): void {
  const { answers = {} } = next;
  const entry: Answer = { question, answer };
  // A reviewer has one answer for each lens, which needs no order by itself. Next
  // to an entry with a revision, it would be read as the older one of the two.
  const ordered =
    [direction, unfinished].some((kind) => key.startsWith(`${kind}-`)) ||
    Object.values(answers).some(({ revision }) => revision !== undefined);
  if (orchestrated(next) || ordered) entry.revision = next.revision + 1;
  next.answers = { ...answers, [key]: entry };
}

export function rememberDirection(next: Task, question: string, answer: string): void {
  remember(next, answerKey(direction, next), question, answer);
}

/**
 * Ends the stop for unmet work with the words of the person. Every later role
 * reads them next to the list of that work, so that none reports it again.
 */
export function settleUnmet(next: Task, answer: string): void {
  const { merge, unmet } = next;
  if (unmet === undefined) return;
  const done = merge?.summary ? `「${merge.summary}」` : '';
  const draft = merge === undefined ? '' : ` 途中の変更は未検証のまま引き継ぎます。${done}`;
  remember(next, answerKey(unfinished, next), `${unmetQuestion(unmet)}${draft}`, answer);
  delete next.unmet;
}

/**
 * Makes a note the one that the author still has to answer. Without an
 * orchestrator nothing else records it, so the note that it replaces is kept.
 */
export function direct(next: Task, note: string): void {
  const { guidance: previous = '' } = next;
  if (!orchestrated(next) && previous !== '' && previous !== note) {
    rememberDirection(next, '以前の指示', previous);
  }
  next.guidance = note;
}

/** The answers to questions. The given record stays as it is. */
export function withoutDirections(answers: Task['answers'] = {}): Record<string, Answer> {
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !key.startsWith(`${direction}-`)));
}

/** Drops the directions about a draft that an approval has replaced. */
export function forgetDirections(next: Task): void {
  const kept = withoutDirections(next.answers);
  if (Object.keys(kept).length === 0) delete next.answers;
  else next.answers = kept;
}
