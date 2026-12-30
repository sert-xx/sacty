import type { Project } from '@sacty/contracts/config';

import { inSources } from '../job/paths.js';
import { same } from './compare.js';

type Source = Pick<Project, 'source' | 'path' | 'branch' | 'github' | 'source_paths'>;

export interface Target {
  path?: string;
  github?: string;
}

/**
 * Whether the second list permits every path of the first one. An omitted list
 * means the whole project, so it only fits into another omitted list.
 */
export function within(paths: readonly string[] = [], permitted: readonly string[] = []): boolean {
  if (permitted.length === 0) return true;
  return paths.length > 0 && paths.every((path) => inSources(path, permitted));
}

/** The fields that decide which files a project reads. */
export function sourceOf({ source = 'local', path, branch, github, source_paths }: Source): Source {
  return { source, path, branch, github, source_paths };
}

/** Whether what was read under the earlier settings may still be read now. */
export function readable(before: Source, now: Source): boolean {
  const repository = (project: Source): Source => ({ ...sourceOf(project), source_paths: undefined });
  return same(repository(before), repository(now)) && within(before.source_paths, now.source_paths);
}

/**
 * Whether both name one repository. Links can give one directory several paths,
 * which only the disk can tell. The caller therefore has to compare the paths.
 */
export function sameTarget(a: Target, b: Target, samePath: (a: string, b: string) => boolean): boolean {
  if (a.github && b.github && repositoryKey(a.github) === repositoryKey(b.github)) return true;
  if (!a.path || !b.path) return false;
  return a.path === b.path || samePath(a.path, b.path);
}

function repositoryKey(name: string): string {
  return name.toLowerCase().replace(/\.git$/, '');
}

/**
 * The name to use for a context or a backend. The project can replace a default
 * that it does not permit, but never an explicit request. That gives undefined.
 */
export function pick(
  requested: string | undefined,
  fallback: string,
  permitted: readonly string[] = [],
): string | undefined {
  const accepts = (name: string): boolean => permitted.length === 0 || permitted.includes(name);
  if (requested) return accepts(requested) ? requested : undefined;
  return accepts(fallback) ? fallback : permitted[0];
}
