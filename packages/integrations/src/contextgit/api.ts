import { commitPattern } from '@sacty/config/context';

import { ContextGitError } from './error.js';

/**
 * All that the context needs from GitHub. A payload is sent with POST, and
 * everything else is a GET. The path is relative to the API of github.com,
 * including "graphql". Returns the decoded JSON of a successful reply, which can
 * have several MiB, and rejects otherwise.
 */
export type GitHubApi = (path: string, signal?: AbortSignal, payload?: object) => Promise<unknown>;

export type Fields = Readonly<Record<string, unknown>>;

export function fields(value: unknown): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ContextGitError('read');
  }
  return value as Fields;
}

export function items(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw new ContextGitError('read');
  return value.map(fields);
}

export function text(value: unknown): string {
  if (typeof value !== 'string') throw new ContextGitError('read');
  return value;
}

export function objectId(value: unknown): string {
  const id = text(value);
  if (!commitPattern.test(id)) throw new ContextGitError('read');
  return id;
}

export function sameName(a: unknown, b: string): boolean {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
}
