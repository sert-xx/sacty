type Version = readonly [major: number, minor: number, patch: number];
/** Starts with the first version and ends before the second one. */
type Range = readonly [from: Version, to: Version];

const first: Version = [0, 0, 0];
const endless: Version = [Number.POSITIVE_INFINITY, 0, 0];

const maxLength = 60;
const versionPattern =
  /^v?(\d{1,6})(?:\.(\d{1,6}|[x*]))?(?:\.(\d{1,6}|[x*]))?(?:[.+-][\w.+-]{0,16}|(?:a|b|rc)\d{1,3})?$/i;
const exactPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[+-][\w.+-]{1,16})?$/;
const comparatorPattern = /^(>=|<=|===?|=|~>|~=|[<>~^])?([^<>=~^]+)$/;

/** Tools whose minor versions differ as much as the major versions of others. */
const minorLines: ReadonlySet<string> = new Set(['go', 'php', 'playwright', 'python', 'ruby', 'rust']);

/**
 * Whether an installed version is one that the project asks for. Undefined if
 * the texts do not settle it, so that nothing is excluded by a guess. A version
 * without an operator names a line: an older line does not fit, and whether a
 * newer one does is not known.
 */
export function versionFits(tool: string, stated: string, installed: string): boolean | undefined {
  // Java 8 and earlier are also written as 1.8.
  const plain = (text: string): string => (tool === 'java' ? text.replace(/(?<![\d.])1\.(?=\d)/g, '') : text);
  const numbers = parseVersion(plain(installed));
  if (numbers === undefined || numbers.length === 0) return undefined;
  const now = spanOf(numbers);
  const answers = plain(stated)
    .split('||')
    .map((part) => fitsPart(tool, words(part), now));
  if (answers.includes(true)) return true;
  return answers.every((answer) => answer === false) ? false : undefined;
}

/**
 * The text of a version if every part of it is understood. Anything else that a
 * project writes in its place is not passed on, because workers read the result.
 */
export function readableVersion(text: string): string | undefined {
  if (text.length > maxLength) return undefined;
  const version = text.trim().replace(/\s+/g, ' ');
  const parts = version.split('||').map(words);
  const known = parts.every((part) => part.length > 0 && part.every((word) => rangeOf(word) !== undefined));
  return known ? version : undefined;
}

/** Whether the text is one complete version, as a lock file states it. It is readable then, too. */
export function exactVersion(text: string): boolean {
  return exactPattern.test(text);
}

function words(part: string): string[] {
  return part
    .replace(/([<>=~^]) +/g, '$1')
    .split(/[\s,]+/)
    .filter((word) => word !== '');
}

function fitsPart(tool: string, part: readonly string[], now: Range): boolean | undefined {
  const [only] = part;
  if (only === undefined) return undefined;
  const pinned = part.length === 1 ? parseVersion(only) : undefined;
  if (pinned !== undefined && pinned.length > 0) return fitsLine(tool, pinned, now);

  let [from, to]: Range = [first, endless];
  for (const word of part) {
    const range = rangeOf(word);
    if (range === undefined) return undefined;
    if (compare(range[0], from) > 0) from = range[0];
    if (compare(range[1], to) < 0) to = range[1];
  }
  if (compare(now[0], from) >= 0 && compare(now[1], to) <= 0) return true;
  return compare(now[1], from) <= 0 || compare(now[0], to) >= 0 ? false : undefined;
}

/** The patch is ignored, because an image is not rebuilt for every one of them. */
function fitsLine(tool: string, pinned: readonly number[], now: Range): boolean | undefined {
  const [start, end] = spanOf(pinned.slice(0, minorLines.has(tool) ? 2 : 1));
  if (compare(now[1], start) <= 0) return false;
  const [from] = spanOf(pinned.slice(0, 2));
  return compare(now[0], from) >= 0 && compare(now[1], end) <= 0 ? true : undefined;
}

/** The versions that one comparison such as ">=24" or "3.12.*" admits. */
function rangeOf(word: string): Range | undefined {
  const [, operator = '', text = ''] = comparatorPattern.exec(word) ?? [];
  const numbers = parseVersion(text);
  if (numbers === undefined) return undefined;
  if (numbers.length === 0) return [first, endless];
  const [major, minor = 0] = numbers;
  const [from, to] = spanOf(numbers);
  switch (operator) {
    case '>=':
      return [from, endless];
    case '>':
      return [to, endless];
    case '<':
      return [first, from];
    case '<=':
      return [first, to];
    case '^':
      return [from, major > 0 ? [major + 1, 0, 0] : [0, minor + 1, 0]];
    case '~':
      return [from, numbers.length === 1 ? [major + 1, 0, 0] : [major, minor + 1, 0]];
    case '~=':
    case '~>':
      return [from, numbers.length < 3 ? [major + 1, 0, 0] : [major, minor + 1, 0]];
    default:
      return [from, to];
  }
}

/** The written numbers up to the first wildcard. None of them for a wildcard alone. */
function parseVersion(text: string): number[] | undefined {
  if (/^[x*]$/i.test(text)) return [];
  const match = versionPattern.exec(text);
  if (match === null) return undefined;
  const numbers: number[] = [];
  for (const part of match.slice(1, 4)) {
    if (part === undefined || /^[x*]$/i.test(part)) break;
    numbers.push(Number(part));
  }
  return numbers;
}

/** Every version that begins with the given numbers. */
function spanOf([major = 0, minor, patch]: readonly number[]): Range {
  const from: Version = [major, minor ?? 0, patch ?? 0];
  if (minor === undefined) return [from, [major + 1, 0, 0]];
  return [from, patch === undefined ? [major, minor + 1, 0] : [major, minor, patch + 1]];
}

function compare(a: Version, b: Version): number {
  // The difference of two infinite numbers is NaN, which counts as equal here.
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
