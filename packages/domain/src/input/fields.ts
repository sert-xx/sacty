import type { Guard } from '../policy/shape.js';
import { codePoints, short } from '../policy/text.js';

const maxIssue = 0x7fff_ffff;
const previewPattern = /^[0-9a-f]{64}$/;

/** Text that can have several lines, unlike `short`. */
export function plain(text: string, limit: number): boolean {
  // A code point has at most two units, so a huge text is never split.
  if (text.length > limit * 2 || !text.isWellFormed() || text.includes('\0')) return false;
  return codePoints(text) <= limit;
}

/** Leaves out undefined fields, so that equal requests have equal digests. */
export function compact<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T;
}

/** A form sends an empty list if nobody made a choice. */
export function listed(values: readonly string[] | undefined): string[] | undefined {
  return values === undefined || values.length === 0 ? undefined : [...values];
}

/** An empty text also means that nobody made a choice. */
export function chosen<T extends string>(
  value: string | undefined,
  accepts: Guard<T>,
  problem: string,
): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (!accepts(value)) throw new Error(problem);
  return value;
}

/** Zero stands for no issue. */
export function checkIssue(issue: number): void {
  if (issue < 0 || issue > maxIssue) throw new Error('Issue 番号が不正です');
}

export function checkRevision(revision: number): void {
  if (revision < 1) throw new Error('内容を確認したときのタスクの版を、1以上の整数で指定してください');
}

/** An empty preview confirms nothing. A damaged one must not count as absent. */
export function confirmed(preview: string | undefined): string | undefined {
  if (preview === undefined || preview === '') return undefined;
  if (!previewPattern.test(preview)) throw new Error('確認値は、表示された値をそのまま指定してください');
  return preview;
}

/** The number of a record, as assigned by the controller. */
export function checkRecord(ref: string): void {
  if (!short(ref, 128)) throw new Error('記録に表示された原典の番号を指定してください');
}
