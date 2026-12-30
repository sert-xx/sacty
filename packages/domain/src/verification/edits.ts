import type { Check } from '@sacty/contracts/job';
import type { Task, TestEdit, Verification } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { same } from '../project/compare.js';
import { checkRef, withdrawn } from '../task/feedback.js';
import { verified } from '../task/version.js';
import { isTestFile } from './files.js';
import { describesChecks, orderKey, orderNumber, sameSetup } from './runs.js';

/** A line in one version of a file. */
export interface Location {
  file: string;
  line: number;
}

const printedLocation = /(?:^|[ \t(])([^\t\n\v\f\r ():]+):([1-9][0-9]{0,8})(?::[0-9]+)?(?=[)\t\n\v\f\r ]|$)/gm;

/** The places that a command printed, in order and with duplicates. None of them proves a cause. */
export function locations(output: string): Location[] {
  return [...output.matchAll(printedLocation)].map(([, file, line]) => ({ file, line: Number(line) }));
}

/** The removed lines of a patch without renames, numbered as they were before it. */
export function removedLines(patch: string): Location[] {
  const removed: Location[] = [];
  let file = '';
  let line = 0;
  // Within a hunk, a removed line can itself look like the header of a file.
  let hunk = false;
  for (const row of patch.split('\n')) {
    if (row.startsWith('diff --git ')) {
      file = '';
      hunk = false;
    } else if (!hunk && row.startsWith('--- a/')) {
      file = row.slice('--- a/'.length);
    } else if (row.startsWith('@@ -')) {
      line = Number.parseInt(row.slice('@@ -'.length), 10);
      hunk = true;
    } else if (hunk && (row.startsWith('-') || row.startsWith(' '))) {
      if (row.startsWith('-')) removed.push({ file, line });
      line++;
    }
  }
  return removed;
}

/**
 * The earlier failures, newest first, that can explain an edit of a test. Empty
 * if the current version is not verified or removes no line.
 */
export function testEditRuns(task: Task): Verification[] {
  const { candidate, verifications = [] } = task;
  const last = verifications.at(-1);
  const tests = candidate?.test_indices ?? [];
  if (candidate === undefined || candidate.deleted === 0 || tests.length === 0) return [];
  if (last === undefined || !verified(task) || !describesChecks(last, task)) return [];
  return verifications
    .filter((run) => run.failed !== undefined && run.digest !== last.digest && sameSetup(run, last))
    .reverse();
}

/**
 * The lines of tests changed by the current version that one earlier run
 * printed when a command failed. `checks` are the confirmed originals of the run.
 */
export function failedTestLines(task: Task, run: Verification, checks: readonly Check[]): TestEdit[] {
  const { candidate, checks: current = [], verifications = [] } = task;
  const changed = new Set(candidate?.paths.filter(isTestFile));
  const order = verifications.at(-1)?.check_order;
  return checks.flatMap((check, i) => {
    const ref = checkRef(run.revision, i + 1);
    const number = orderNumber(order, orderKey(run.check_order, i));
    if (check.exit === 0 || number < 1 || number > current.length || withdrawn(task, ref)) return [];
    if (!same(check.command, current[number - 1].command)) return [];
    return locations(check.output)
      .filter(({ file }) => changed.has(file))
      .map((location) => ({ ...location, ref }));
  });
}

/**
 * Links the lines that the current patch removes to the newest failure that
 * printed them. `delta` is the version that failed. If it had already changed
 * the file, its line numbers do not fit the base. For display only.
 */
export function testEdits(
  failures: readonly { lines: readonly TestEdit[]; delta: Delta }[],
  patch: string,
): TestEdit[] {
  const key = ({ file, line }: Location): string => `${file}:${line}`;
  const refs = new Map<string, string>();
  for (const { lines, delta } of failures) {
    for (const line of lines) {
      if (!Object.hasOwn(delta, line.file) && !refs.has(key(line))) refs.set(key(line), line.ref);
    }
  }
  return removedLines(patch).flatMap((location) => {
    const ref = refs.get(key(location));
    return ref === undefined ? [] : [{ ...location, ref }];
  });
}
