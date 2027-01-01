import { githubSite } from '@sacty/contracts/github';
import { rejectedAppend } from '@sacty/system/github-append';
import { githubTrust } from '@sacty/system/github-trust';
import { parseJson } from '@sacty/contracts/json';
import { outbound } from '@sacty/system/outbound';
import { run } from '@sacty/system/process';

import { GitHubError } from './error.js';

export interface GhOptions {
  input?: string | undefined;
  signal?: AbortSignal | undefined;
}

/** Returns the output of a successful command. Any other outcome is a GitHubError. */
export type Gh = (args: readonly string[], options?: GhOptions) => Promise<string>;

// GitHub ends a recursive tree at 7 MB. A blob of 4 MiB is smaller in base64.
const maxBytes = 8 * 1024 * 1024;
const timeoutMs = 60_000;

const inherited = [
  'PATH',
  'HOME',
  'USER',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'GH_CONFIG_DIR',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'HTTPS_PROXY',
  'NO_PROXY',
];

function environment(args: readonly string[]): NodeJS.ProcessEnv {
  const at = args.indexOf('--hostname'),
    repo = args.indexOf('--repo');
  const host = at >= 0 ? args[at + 1] : repo >= 0 ? githubSite(args[repo + 1]).host : 'github.com';
  const env: NodeJS.ProcessEnv = {};
  for (const name of inherited) {
    if (host !== 'github.com' && (name === 'GH_TOKEN' || name === 'GITHUB_TOKEN')) continue;
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    ...githubTrust(host),
    GH_HOST: host,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GIT_TERMINAL_PROMPT: '0',
    NO_COLOR: '1',
  };
}

// The status line of an answer that was requested with its headers. GitHub has
// not carried out such a request. A timeout (408) does not prove that.
const refusal = /^HTTP\/[0-9.]+ (4(?!08)[0-9]{2}) /;

// GitHub answers a failed GraphQL mutation with 200. Only these types prove that
// it has not carried it out. An internal error or a timeout has none of them.
const rejections: ReadonlySet<unknown> = new Set([
  'FORBIDDEN',
  'INSUFFICIENT_SCOPES',
  'NOT_FOUND',
  'STALE_DATA',
  'UNPROCESSABLE',
]);

function rejectsMutation(answer: string): boolean {
  const body = /^HTTP\/[0-9.]+ 200 .*?\r?\n\r?\n(.*)$/s.exec(answer)?.[1];
  if (body === undefined) return false;
  const { errors = [] } = fields(decode(body));
  const found = items(errors);
  return found.length > 0 && found.every(({ type }) => rejections.has(type));
}

/** Uses the login of the gh command, so the token is never read by this process. */
export const systemGh: Gh = async (args, { input, signal } = {}) => {
  let refused: string | undefined;
  try {
    const env = environment(args);
    const { stdout, code } = await outbound(
      'github',
      'https://' + env.GH_HOST,
      () => run('gh', args, { env, input, signal, maxBytes, timeoutMs }),
      { signal },
    );
    if (code === 0) return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
    refused = refusal.exec(stdout.toString('latin1', 0, 32))?.[1];
    if (refused === undefined && args.includes('graphql') && input && rejectedAppend(stdout.toString()))
      refused = '200';
    if (refused === undefined && rejectsMutation(stdout.toString())) refused = '200';
  } catch {
    // Reported below, without the cause.
  }
  if (refused === undefined) throw new GitHubError('unavailable');
  throw new GitHubError('refused', undefined, Number(refused));
};

export interface Route {
  host: string;
  path: string;
}
export function endpoint(id: string, path: string): Route {
  return { host: githubSite(id).host, path };
}
export function repoRoute(id: string, suffix = ''): Route {
  const { host, name } = githubSite(id);
  return { host, path: 'repos/' + name + suffix };
}
function apiArgs(route: string | Route): string[] {
  const { host, path } = typeof route === 'string' ? { host: 'github.com', path: route } : route;
  return ['api', '--hostname', host, path];
}

/**
 * Calls the REST API. With a payload it creates something, otherwise it reads. The
 * path `graphql` always takes a payload, and there the query decides.
 */
export async function callApi(
  gh: Gh,
  path: string | Route,
  signal: AbortSignal | undefined,
  payload?: object,
): Promise<unknown> {
  const args = apiArgs(path);
  if (payload === undefined) return decode(await gh(args, { signal }));
  const input = JSON.stringify(payload);
  return decode(await gh([...args, '--method', 'POST', '--input', '-'], { input, signal }));
}

/**
 * Writes something that other people can see. It rejects with `refused` only if
 * GitHub itself answered that it did not. After any other outcome, read the
 * result, because the answer to a successful request can be lost.
 */
export async function createVisible(
  gh: Gh,
  path: string | Route,
  payload: object,
  signal: AbortSignal | undefined,
): Promise<void> {
  const args = [...apiArgs(path), '--include', '--method', 'POST', '--input', '-'];
  await gh(args, { input: JSON.stringify(payload), signal });
}

export function decode(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    throw new GitHubError('unavailable');
  }
}

export function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new GitHubError('unavailable');
  }
  return value as Record<string, unknown>;
}

export function items(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new GitHubError('unavailable');
  return value.map(fields);
}
