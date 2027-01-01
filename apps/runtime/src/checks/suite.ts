import type { TestSelection } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { validCheck } from '@sacty/domain/job';

import { CheckLog, headSize, shownHead, windowSize } from './log.js';

const summaryLine = /^[ \t]*Test Files[ \t]/;
const summaryTotals =
  /^[ \t]*Test Files[ \t]+(?:([0-9]{1,6}) passed(?: \| ([0-9]{1,6}) skipped)?|([0-9]{1,6}) skipped) \(([0-9]{1,6})\)[ \t]*\r?$/;
// The name starts with a visible character. Otherwise a long run of spaces
// could be divided in many ways, and the checked project controls this text.
const passedLine =
  /^[ \t]*✓[ \t]+([^ \t\r\n][^\r\n]*?) \([0-9]+ tests?(?: \| [0-9]+ skipped)?\)[ \t]+[0-9.]+m?s[ \t]*\r?$/;

const newline = 0x0a;

/**
 * Reads which test files a passing command reports. This is only a hint. It
 * returns undefined without a summary, and zero counts for an ambiguous one.
 * Files are listed only if every counted file is known in the source tree.
 */
export function reportedTests(output: string, files?: Files): TestSelection | undefined {
  const lines = output.split('\n');
  const [summary, ...others] = lines.filter((line) => summaryLine.test(line));
  if (summary === undefined) return undefined;

  const ambiguous: TestSelection = { count: 0 };
  const totals = summaryTotals.exec(summary);
  // With several summaries, nothing tells which files belong to which one.
  if (totals === null || others.length > 0) return ambiguous;
  const count = Number(totals[1] ?? 0);
  const skipped = Number(totals[2] ?? totals[3] ?? 0);
  const counted: TestSelection = { count, ...(skipped > 0 && { skipped }) };
  if (count + skipped !== Number(totals[4]) || !validSelection(counted)) return ambiguous;

  if (files === undefined || count === 0) return counted;
  const names = passedFiles(lines, files);
  if (names === undefined || names.size !== count) return counted;
  const complete: TestSelection = { ...counted, files: [...names].sort() };
  return validSelection(complete) ? complete : counted;
}

/** Returns undefined if a name is unknown or repeated. */
function passedFiles(lines: readonly string[], files: Files): Set<string> | undefined {
  const names = new Set<string>();
  for (const line of lines) {
    const name = passedLine.exec(line)?.[1].replace(/^\.\//, '');
    if (name === undefined) continue;
    if (!Object.hasOwn(files, name) || names.has(name)) return undefined;
    names.add(name);
  }
  return names;
}

/** The limits apply to a selection as part of a check. */
function validSelection(selection: TestSelection): boolean {
  return validCheck({
    test_selection: selection,
    command: ['true'],
    exit: 0,
    output: '',
    truncated: false,
    duration_ms: 0,
  });
}

/**
 * Makes room for diagnostics from the middle of a long log by counting progress
 * lines instead of showing them. Only for a log whose passing files were all
 * matched against the source tree. Returns the original text if nothing but
 * progress is missing from it.
 *
 * The outer half of the head and of the tail stays as it is. A count is shorter
 * than any line it replaces, so whatever fitted before still fits.
 */
export function retainDiagnostics(full: Buffer, original: string): string {
  const tailSize = windowSize - headSize;
  const compact = new CheckLog();
  let missing = false;
  let passed = 0;
  for (const [start, end] of lineRanges(full)) {
    const line = full.toString('utf8', start, end).trimEnd();
    if (start >= headSize / 2 && end <= full.length - tailSize / 2 && onlyProgress(line)) {
      passed++;
      continue;
    }
    if (passed > 0) compact.write(Buffer.from(`合格${passed}行省略\n`));
    passed = 0;
    if (start < full.length - tailSize && end > shownHead && line !== '') missing = true;
    compact.write(full.subarray(start, end));
  }
  return missing ? compact.text() : original;
}

/** In bytes. Each line includes its newline. */
function* lineRanges(data: Buffer): Generator<[start: number, end: number]> {
  let start = 0;
  while (start < data.length) {
    const at = data.indexOf(newline, start);
    const end = at < 0 ? data.length : at + 1;
    yield [start, end];
    start = end;
  }
}

function onlyProgress(line: string): boolean {
  return !line.includes('skipped') && !line.includes('(0 test') && passedLine.test(line);
}
