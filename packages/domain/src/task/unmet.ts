import type { Problem } from '@sacty/contracts/job';
import type { UnmetRecord } from '@sacty/contracts/task';

import { shorten } from './text.js';

/** Tells a person what to decide and what is missing. The record keeps the complete list. */
export function unmetProblem(record: UnmetRecord): Problem {
  const message = `依頼に必要な作業を実施できないため、納品や承認に進めず止めました。確かめた結果を回答してください。不要な作業は、不要と回答してください。未実施の作業：${remainingWork(record, 600)}`;
  return { code: 'unmet', message };
}

/**
 * The question that an answer settles, for every later role. It leaves out what
 * the worker says it has done, because nobody has verified that.
 */
export function unmetQuestion(record: UnmetRecord): string {
  return `次の作業を実施できません。確かめた結果か、不要かを回答してください。${remainingWork(record, 2400)}`;
}

function remainingWork({ items }: UnmetRecord, limit: number): string {
  return shorten(items.map(({ feature, remaining }) => `「${feature}」${remaining}`).join(' / '), limit);
}
