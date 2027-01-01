import type { PullRevision, ReviewMessage, ReviewDelivery } from '@sacty/contracts/reviews';
import { GitHubError } from './error.js';
import { callApi, createVisible, endpoint, fields, type Gh } from './gh.js';
import { listRows, positive, pullRoute } from './review-api.js';

export async function viewer(gh: Gh, github: string, signal?: AbortSignal): Promise<string> {
  const user = fields(await callApi(gh, endpoint(github, 'user'), signal));
  return String(positive(user.id));
}
export async function submitComment(
  gh: Gh,
  revision: PullRevision,
  message: ReviewMessage,
  signal?: AbortSignal,
): Promise<void> {
  const comments = message.comments.map(({ body, path, line }) => ({ body, path, line, side: 'RIGHT' }));
  const payload = {
    commit_id: revision.head,
    event: 'COMMENT',
    body: message.body,
    ...(comments.length && { comments }),
  };
  await createVisible(gh, pullRoute(revision, '/reviews'), payload, signal);
}

function sameText(actual: unknown, expected: string): boolean {
  return typeof actual === 'string' && actual.replaceAll('\r\n', '\n').trim() === expected.trim();
}

/** Reconciliation never posts, even if GitHub has not made a successful write visible yet. */
export async function findComment(
  gh: Gh,
  { github, number, head }: PullRevision,
  message: ReviewMessage,
  actor: string,
  signal?: AbortSignal,
): Promise<ReviewDelivery | undefined> {
  const prefix = '/pulls/' + positive(number) + '/reviews';
  const reviews = await listRows(gh, github, prefix, signal);
  const matches = reviews.filter(
    (row) =>
      row.state === 'COMMENTED' &&
      row.commit_id === head &&
      row.user &&
      String(fields(row.user).id) === actor &&
      sameText(row.body, message.body),
  );
  if (!matches.length) {
    const marker = message.body.match(/<!-- sacty-review:[a-f0-9]+ -->/)?.[0];
    if (
      !marker ||
      reviews.some(
        (row) =>
          row.user &&
          String(fields(row.user).id) === actor &&
          typeof row.body === 'string' &&
          row.body.includes(marker),
      )
    )
      throw new GitHubError('unavailable');
    return undefined;
  }
  if (matches.length !== 1) throw new GitHubError('changed');
  const id = positive(matches[0].id);
  const lines = message.comments.length
    ? (await listRows(gh, github, '/pulls/' + number + '/comments', signal)).filter(
        (line) => line.pull_request_review_id === id && !line.in_reply_to_id,
      )
    : [];
  if (lines.length !== message.comments.length) throw new GitHubError('unavailable');
  const pending = [...lines];
  for (const { path, line, body } of message.comments) {
    const at = pending.findIndex(
      (row) =>
        row.path === path &&
        (row.original_line ?? row.line) === line &&
        row.side === 'RIGHT' &&
        sameText(row.body, body) &&
        row.user &&
        String(fields(row.user).id) === actor &&
        row.pull_request_review_id === id,
    );
    if (at === -1) throw new GitHubError('unavailable');
    pending.splice(at, 1);
  }
  return {
    id: String(id),
    actor,
    head,
    ids: ['review:' + id, ...lines.map((row) => 'line:' + positive(row.id))],
  };
}
