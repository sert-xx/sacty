import type { PullAddress } from '@sacty/contracts/reviews';
import { GitHubError } from './error.js';
import { callApi, items, repoRoute, type Gh } from './gh.js';
type Fields = Record<string, unknown>;
export function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new GitHubError('unavailable');
  return value;
}
export function pullRoute({ github, number }: PullAddress, suffix = '') {
  return repoRoute(github, '/pulls/' + String(positive(number)) + suffix);
}

/** Do not use an URL returned by GitHub for another call, even for pagination. */
export async function listRows(gh: Gh, github: string, route: string, signal?: AbortSignal): Promise<Fields[]> {
  const found: Fields[] = [];
  for (let page = 1; page <= 31; page++) {
    const rows = items(await callApi(gh, repoRoute(github, route + '?per_page=100&page=' + page), signal));
    found.push(...rows);
    if (rows.length < 100) return found;
  }
  throw new GitHubError('truncated');
}
