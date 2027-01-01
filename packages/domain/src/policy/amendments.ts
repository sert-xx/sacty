import { digest } from '@sacty/contracts/digest';
import type { Amendment, Amendments } from '@sacty/contracts/policy';

import { validateCriteria } from './brief.js';
import { integer, list, shape, text } from './shape.js';
import { short } from './text.js';

const isAmendments = list(
  shape<Amendment>({ revision: integer, number: integer, after: text }, { before: text }),
);

/** The revision of the last amendment, or zero. */
export function amendmentRevision(changes: Amendments | undefined): number {
  return changes?.at(-1)?.revision ?? 0;
}

/**
 * Reconstructs the current criteria. The short initial proposal has its own
 * limit. Later explicit requirements of a person need not fit in it.
 */
export function applyAmendments(changes: Amendments | undefined, original: readonly string[]): string[] {
  const active = [...original];
  if (changes === undefined || changes.length === 0) return active;
  validateCriteria(active);
  if (!isAmendments(changes)) throw new Error('条件の訂正履歴の形式が不正です');
  const used = new Set(active.map((item) => item.trim()));
  let previous = 0;
  for (const { revision, number, before = '', after } of changes) {
    if (
      revision <= previous ||
      number < 1 ||
      number > active.length + 1 ||
      !short(after, 140) ||
      after.trim() !== after ||
      used.has(after)
    ) {
      throw new Error(
        '条件の番号や内容を確認してください。新しい条件は重複しない140文字以内の一文で指定します',
      );
    }
    if (number === active.length + 1) {
      if (before !== '') throw new Error('追加条件に変更前の値があります');
      active.push(after);
    } else {
      if (active[number - 1] !== before) throw new Error('変更する前の条件が一致しません');
      used.delete(before.trim());
      active[number - 1] = after;
    }
    used.add(after);
    previous = revision;
  }
  return active;
}

/**
 * Identifies a version together with its amendments. Returning to an earlier
 * wording gives a new identity, so an old judgment is never reused for it.
 */
export function amendmentTarget(changes: Amendments | undefined, version: string): string {
  return changes === undefined || changes.length === 0 ? version : digest([version, changes]);
}
