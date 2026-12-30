import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const branchPattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,149}$/;

// A full reference and a commit would be further ways to name one branch.
const otherRevision = /^(?:refs\/|HEAD$|[0-9a-f]{40}$|[0-9a-f]{64}$)/i;

/** Relative paths start at the directory of the settings file. */
export function resolvePath(baseDir: string, path: string): string {
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(baseDir, path);
}

/** Accepts owner/name on GitHub. */
export function validRepository(name: string): boolean {
  return repositoryPattern.test(name) && !name.includes('..') && !name.endsWith('/.');
}

/** Stricter than Git. The name can never be taken for an option or a range. */
export function validBranch(name: string): boolean {
  return branchPattern.test(name) && !/\.\.|\/\/|[/.]$|\.lock$/.test(name);
}

/** Accepts the short name of a branch or a tag. The path only names the setting in an error. */
export function checkRevision(name: string, path: string, expected: string): void {
  if (!validBranch(name) || otherRevision.test(name)) {
    throw new Error(`${path} には${expected}を指定してください。refs/ で始まる名前とコミットは使えません`);
  }
}

export interface Target {
  path?: string;
  github?: string;
}

/** Whether both name one repository, even by different spellings or links. */
export function sameTarget(a: Target, b: Target): boolean {
  if (a.github && b.github && repositoryKey(a.github) === repositoryKey(b.github)) return true;
  if (!a.path || !b.path) return false;
  if (a.path === b.path) return true;
  const first = identity(a.path);
  return first !== undefined && first === identity(b.path);
}

function repositoryKey(name: string): string {
  return name.toLowerCase().replace(/\.git$/, '');
}

function identity(path: string): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    // A repository that cannot be read is reported when it is used.
    return undefined;
  }
}
