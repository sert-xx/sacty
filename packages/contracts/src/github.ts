import { parseGitUrl, validRepository } from './git-url.js';

export interface GitHubSite {
  host: string;
  /** The REST API and GraphQL use the name without its host. */
  name: string;
  url: string;
}

/** Only DNS names served as GHES by gh. A cloud alias could select the wrong credentials. */
export function enterpriseHost(host: string): boolean {
  return (
    host.length <= 253 &&
    host.includes('.') &&
    !host.startsWith('github.com.') &&
    !/^(?:github\.localhost|github\.com)$|\.(?:github|ghe)\.com$/.test(host) &&
    host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) &&
    /[a-z]/.test(host.split('.').at(-1) ?? '')
  );
}

/**
 * A repository travels as owner/name for github.com (including saved tasks)
 * or host/owner/name for an explicitly configured Enterprise Server. No URL
 * or protocol is accepted by the runtime, no default on malformed input.
 */
export function githubSite(id: string): GitHubSite {
  const host = id.split('/').length === 2 ? 'github.com' : id.slice(0, id.indexOf('/'));
  const name = host === 'github.com' ? id : id.slice(host.length + 1);
  if (!(host === 'github.com' || enterpriseHost(host)) || !validRepository(name)) {
    throw new Error('GitHub のリポジトリ識別子が不正です');
  }
  return { host, name, url: `https://${host}/${name}` };
}

export function validGithubId(id: string, hosts?: readonly string[]): boolean {
  try {
    const { host } = githubSite(id);
    return host === 'github.com' || hosts === undefined || hosts.includes(host);
  } catch {
    return false;
  }
}

/** A Git server is not automatically a GitHub API. Only the operator declares that. */
export function configuredGithub(repository: string, hosts: readonly string[] = []): string | undefined {
  const { github, host, transport, url } = parseGitUrl(repository);
  if (github !== undefined) return github;
  if (transport !== 'https' || !hosts.includes(host) || !enterpriseHost(host)) return undefined;
  const name = url.slice(('https://' + host + '/').length).replace(/\.git$/, '');
  return validRepository(name) ? host + '/' + name : undefined;
}

/** Exact human-facing URL, not a redirect, a URL with credentials, a subpage or a single comment. */
export function githubLink(
  url: string,
  section: 'pull' | 'issues',
): { github: string; number: number } | undefined {
  const [, host, name, part, digits] =
    /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/(pull|issues)\/([1-9][0-9]{0,9})$/.exec(url) ?? [];
  if (!host || !name || !digits || part !== section || !validRepository(name) || name.endsWith('.git'))
    return undefined;
  const github = host === 'github.com' ? name : host + '/' + name;
  if (!validGithubId(github)) return undefined;
  return { github, number: Number(digits) };
}
