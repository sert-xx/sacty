import type { GitHubSubscription, Match } from '@sacty/contracts/automation';
import { digest } from '@sacty/contracts/digest';
import { githubSite } from '@sacty/contracts/github';
import { GitHubError } from './error.js';
import { callApi, items, repoRoute, type Gh } from './gh.js';

function invalid(): never {
  throw new GitHubError('unavailable');
}
function field(value: unknown, name: string): string {
  if (!value || typeof value !== 'object') return '';
  const v = (value as Record<string, unknown>)[name];
  return typeof v === 'string' ? v : '';
}
function date(value: unknown): number {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : invalid();
}
function equal(left: string, right: string) {
  return left.toLowerCase() === right.toLowerCase();
}

async function list(gh: Gh, repo: string, path: string, signal?: AbortSignal) {
  const all: Record<string, unknown>[] = [];
  const joiner = path.includes('?') ? '&' : '?';
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    signal?.throwIfAborted();
    const rows = items(await callApi(gh, repoRoute(repo, path + joiner + 'per_page=100&page=' + page), signal));
    if (rows.length > 100) invalid();
    const mark = digest(rows.map((row) => row.id));
    if (seen.has(mark)) invalid();
    seen.add(mark);
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}
/** The issue author is not necessarily the person who attached a label or requested a review. */
export async function subscriptions(
  gh: Gh,
  repo: string,
  rule: GitHubSubscription,
  since: number,
  signal?: AbortSignal,
): Promise<Match[]> {
  const reviewer = rule.event === 'review-request',
    pr = rule.event !== 'issue-label';
  const route = reviewer
    ? '/pulls?state=open'
    : '/issues?state=open&labels=' +
      encodeURIComponent(rule.match) +
      (since ? '&since=' + encodeURIComponent(new Date(Math.max(0, since - 600_000)).toISOString()) : '');
  const matches = new Map<string, Match>();
  const home = githubSite(repo).url;
  for (const row of await list(gh, repo, route, signal)) {
    if (!reviewer && !!row.pull_request !== pr) continue;
    const number = row.number;
    if (
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      number > 2147483647 ||
      typeof row.title !== 'string'
    )
      invalid();
    const url = home + (pr ? '/pull/' : '/issues/') + number;
    if (!equal(String(row.html_url), url)) throw new GitHubError('renamed');
    if (row.state !== 'open') continue;
    const touched = date(row.updated_at);
    if (since && touched + 600_000 < since) continue;
    if (
      reviewer
        ? !items(row.requested_reviewers).some((user) => equal(field(user, 'login'), rule.match))
        : !items(row.labels).some((label) => equal(field(label, 'name'), rule.match))
    )
      continue;
    const events = await list(gh, repo, '/issues/' + number + '/events', signal);
    const event = events.findLast((e) =>
      reviewer
        ? (e.event === 'review_requested' || e.event === 'review_request_removed') &&
          equal(field(e.requested_reviewer, 'login'), rule.match)
        : (e.event === 'labeled' || e.event === 'unlabeled') && equal(field(e.label, 'name'), rule.match),
    );
    if (!event || event.event !== (reviewer ? 'review_requested' : 'labeled')) {
      const id = String(number);
      matches.set(id, {
        id,
        key: '#' + id,
        url,
        title: row.title,
        actor: '',
        eligible: false,
        at: touched,
        updated: touched,
        reason: '付与した人を履歴から確認できません',
        fingerprint: digest([repo, id, 'missing', touched]),
      });
      continue;
    }
    const actor = field(event.actor, 'login');
    const eligible = !!actor && rule.actors.some((a) => equal(a, actor));
    const at = date(event.created_at);
    const id = String(number);
    matches.set(id, {
      id,
      key: '#' + number,
      url,
      title: row.title,
      actor,
      eligible,
      at,
      updated: touched,
      reason: eligible ? undefined : 'ラベルを付けた人またはレビューを依頼した人が信頼対象外です',
      fingerprint: digest([repo, id, String(event.id), at, actor]),
    });
  }
  return [...matches.values()];
}
