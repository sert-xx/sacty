import { githubSite, enterpriseHost } from '@sacty/contracts/github';
import { commitPattern } from '@sacty/config/context';

import { ContextGitError } from './error.js';

/**
 * All that the context needs from GitHub. A payload is sent with POST, and
 * everything else is a GET. The path is relative to the selected host,
 * including "graphql". Returns the decoded JSON of a successful reply, which can
 * have several MiB, and rejects otherwise.
 */
export type GitHubApi = (
  path: string,
  signal?: AbortSignal,
  payload?: object,
  host?: string,
) => Promise<unknown>;

/** Convert a registered enterprise repository identifier at the REST boundary.
 * The host never becomes part of owner/name on the wire. */
export function hostedApi(api: GitHubApi): GitHubApi {
  return (path, signal, payload, host) => {
    const parts = /^repos\/([^/]+)\/([^/]+)\/([^/?]+)(.*)$/.exec(path);
    if (!parts || !enterpriseHost(parts[1])) return api(path, signal, payload, host);
    const site = githubSite(parts.slice(1, 4).join('/'));
    return api('repos/' + site.name + parts[4], signal, payload, site.host);
  };
}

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
