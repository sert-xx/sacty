import type { Check, TestSelection } from '@sacty/contracts/job';

import { completeSelection, knownSelection, validCheck } from '../job.js';
import { same } from '../project/compare.js';

/**
 * How much a command said about the tests it ran. A silent one reported none,
 * like a type check. The totals of an ambiguous one are unknown. A counted one
 * has totals without names, and a listed one names every file that passed.
 */
export type Coverage = 'silent' | 'ambiguous' | 'counted' | 'listed';

/** The report of one successful command. */
export interface Suite {
  command: readonly string[];
  coverage: Coverage;
  count: number;
  skipped: number;
  /** Empty unless the suite is listed. */
  files: ReadonlySet<string>;
}

/** A command that covers less than it did on the base. */
export interface Loss {
  /** One-based. */
  number: number;
  before: Suite;
  after: Suite;
  /** Files that were listed before and are not listed now. */
  missing: string[];
  /** How many of them another command lists now. */
  elsewhere: number;
}

function coverage(selection: TestSelection | undefined): Coverage {
  if (selection === undefined) return 'silent';
  if (!knownSelection(selection)) return 'ambiguous';
  return completeSelection(selection) ? 'listed' : 'counted';
}

/** Undefined if a command failed, because its report does not show what would have run. */
export function suites(checks: readonly Check[]): Suite[] | undefined {
  if (!checks.every((check) => check.exit === 0 && validCheck(check))) return undefined;
  return checks.map(({ command, test_selection: selection }) => ({
    command,
    coverage: coverage(selection),
    count: selection?.count ?? 0,
    skipped: selection?.skipped ?? 0,
    files: new Set(selection?.files),
  }));
}

export function silent(now: readonly Suite[]): boolean {
  return now.every((suite) => suite.coverage === 'silent');
}

function counted({ coverage }: Suite): boolean {
  return coverage === 'counted' || coverage === 'listed';
}

/**
 * Compares each command with the same command on the base. A file that moved to
 * another suite is still a loss, because the same runtime and configuration may
 * no longer exercise it. Nothing is compared if the commands do not match.
 * `partial` means that at least one pair has no complete lists.
 */
export function compareSuites(
  base: readonly Suite[],
  now: readonly Suite[],
): { losses: Loss[]; partial: boolean } {
  const losses: Loss[] = [];
  let partial = false;
  const matching = base.every(({ command }, i) => i < now.length && same(command, now[i].command));
  if (!matching) return { losses, partial };
  for (const [i, before] of base.entries()) {
    const after = now[i];
    if (silent([before, after])) continue;
    const listed = before.coverage === 'listed' && after.coverage === 'listed';
    if (!listed) partial = true;
    if (!counted(before) || !counted(after)) continue;
    const missing = listed ? [...before.files].filter((name) => !after.files.has(name)) : [];
    if (missing.length === 0 && before.count <= after.count) continue;
    const elsewhere = missing.filter((name) => now.some(({ files }) => files.has(name))).length;
    losses.push({ number: i + 1, before, after, missing, elsewhere });
  }
  return { losses, partial };
}

/**
 * The changed tests that no command lists, except those already reported as a
 * loss. `partial` means that a command ran tests without listing them, so an
 * absent name proves nothing.
 */
export function unlistedTests(
  changed: readonly string[],
  now: readonly Suite[],
  losses: readonly Loss[],
): { missing: string[]; partial: boolean } {
  if (silent(now)) return { missing: [], partial: false };
  const lost = new Set(losses.flatMap(({ missing }) => missing));
  return {
    missing: changed.filter((name) => !lost.has(name) && !now.some(({ files }) => files.has(name))),
    partial: now.some(({ coverage }) => coverage === 'ambiguous' || coverage === 'counted'),
  };
}

const nodeTotal = /^(?:#|ℹ) (tests|skipped) ([0-9]{1,9})\r?$/;

/** Reads the summary of the Node.js test runner. A repeated or contradictory one says nothing. */
export function nodeTotals(output: string): { tests: number; skipped: number } | undefined {
  const totals = output
    .split('\n')
    .map((line) => nodeTotal.exec(line))
    .filter((match) => match !== null);
  if (totals.length !== 2 || totals[0][1] !== 'tests' || totals[1][1] !== 'skipped') return undefined;
  const [tests, skipped] = totals.map((match) => Number(match[2]));
  return skipped > tests ? undefined : { tests, skipped };
}
