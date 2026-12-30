import { posix } from 'node:path';

import type { Survey } from '@sacty/contracts/task';

const reportedScripts = ['test', 'lint', 'typecheck', 'build', 'check'];
// The project supplies the patterns, and each is compared with every package.
const maxPatterns = 256;

/**
 * Reports the names of common scripts, never their commands, and the workspace
 * directories among the given files. Unusable content is reported as neither.
 */
export function describePackage(
  text: string,
  files: readonly string[],
): Required<Pick<Survey, 'scripts' | 'workspaces'>> {
  const { scripts, workspaces } = parsePackage(text);
  const patterns = workspacePatterns(workspaces);
  return {
    scripts: isRecord(scripts) ? reportedScripts.filter((name) => Object.hasOwn(scripts, name)) : [],
    workspaces: files
      .filter((file) => file.endsWith('/package.json'))
      .map((file) => posix.dirname(file))
      .filter((directory) => patterns.some((pattern) => matches(directory, pattern)))
      .sort(),
  };
}

function parsePackage(text: string): Record<string, unknown> {
  try {
    // npm accepts repeated fields, which the strict parser rejects.
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function workspacePatterns(value: unknown): string[][] {
  const list = isRecord(value) ? value['packages'] : value;
  if (!Array.isArray(list)) return [];
  const patterns: unknown[] = list;
  return patterns
    .filter((pattern) => typeof pattern === 'string')
    .slice(0, maxPatterns)
    .map((pattern) => pattern.replace(/^\.\//, '').replace(/\/$/, '').split('/'));
}

function matches(directory: string, pattern: readonly string[]): boolean {
  const parts = directory.split('/');
  return parts.length === pattern.length && parts.every((part, i) => matchesPart(part, pattern[i] ?? ''));
}

/** Only `*` is special. A regular expression could be made to backtrack for long. */
function matchesPart(name: string, pattern: string): boolean {
  const [head = '', ...middle] = pattern.split('*');
  const tail = middle.pop();
  if (tail === undefined) return name === pattern;
  const end = name.length - tail.length;
  if (end < head.length || !name.startsWith(head) || !name.endsWith(tail)) return false;
  let at = head.length;
  for (const text of middle) {
    const found = name.indexOf(text, at);
    if (found < 0 || found + text.length > end) return false;
    at = found + text.length;
  }
  return true;
}
