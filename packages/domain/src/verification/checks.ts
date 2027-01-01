import { digest } from '@sacty/contracts/digest';
import type { Check } from '@sacty/contracts/job';

import { validCheck } from '../job.js';
import { same } from '../project/compare.js';

/** The time in the heading of a test can differ although the defect is the same. */
const timedHeading =
  /^([ \t]*--- FAIL: \S+|FAIL\t\S+|[ \t]*[×❯] .*[^ \t\r])[ \t]+(?:\([0-9.]+s\)|[0-9.]+m?s)\r?$/;

/**
 * Compares the returned checks with the registered commands and returns the
 * one-based numbers of the failures. A run ends at its first failure, unless
 * `collect` is set. Throws if the record does not show what happened to every
 * command, because a check that never ran must not count as a success.
 */
export function failedChecks(
  required: readonly (readonly string[])[],
  checks: readonly Check[],
  collect: boolean,
): number[] {
  if (checks.length === 0 || checks.length > required.length) throw new Error('検証の件数が一致しません');
  const failed: number[] = [];
  for (const [i, check] of checks.entries()) {
    const ended = failed.length > 0 && !collect;
    if (ended || !validCheck(check) || !same(check.command, required[i])) {
      throw new Error('検証記録が指定した手順と一致しません');
    }
    if (check.exit !== 0) failed.push(i + 1);
  }
  if ((failed.length === 0 || collect) && checks.length !== required.length) {
    throw new Error('必須の検証がすべて実行されていません');
  }
  return failed;
}

/**
 * Identifies a failure across versions. Only the times of a test runner are
 * left out, never other output. Empty for a success, a clipped log or a failure
 * without output, because none of them can be compared.
 */
export function failureFingerprint({ command, exit, output, truncated }: Check): string {
  if (exit === 0 || truncated || output.trim() === '') return '';
  const lines = output.split('\n').map((line) => line.replace(timedHeading, '$1'));
  return digest([command, exit, lines.join('\n')]);
}
