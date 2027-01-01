import { appendRepair, findRepair } from './repair.js';
import type { ReviewGateway } from '@sacty/application/ports';
import { githubSite } from '@sacty/contracts/github';
import type {
  PullAddress,
  PullRevision,
  ReviewFile,
  ReviewPost,
  PullSnapshot,
  RepositoryHealth,
} from '@sacty/contracts/reviews';
import { maxPatch } from '@sacty/domain/job/limits';
import { inSources } from '@sacty/domain/worktree';
import { GitHubError } from './error.js';
import { callApi, fields, repoRoute, endpoint, type Gh } from './gh.js';
import { pullUrl } from './pull.js';
import { readSha, sameUrl } from './repository.js';
import { viewer, findComment, submitComment } from './review-post.js';

import { listRows, positive, pullRoute } from './review-api.js';
function text(value: unknown): string {
  if (typeof value !== 'string') throw new GitHubError('unavailable');
  return value;
}
async function read(gh: Gh, address: PullAddress, signal?: AbortSignal) {
  const { github, number } = address;
  const value = fields(await callApi(gh, pullRoute(address), signal));
  const url = pullUrl(github, number);
  const base = fields(value.base),
    head = fields(value.head),
    into = fields(base.repo);
  if (
    value.number !== number ||
    !sameUrl(value.html_url, url) ||
    !sameUrl(into.html_url, githubSite(github).url)
  )
    throw new GitHubError('renamed');
  if (value.state !== 'open' && value.state !== 'closed') throw new GitHubError('unavailable');
  const fork =
    !head.repo ||
    !sameUrl(fields(head.repo).html_url, githubSite(github).url) ||
    fields(head.repo).id !== positive(into.id);
  const branch = text(base.ref),
    ref = text(head.ref);
  let writable = false;
  if (!fork && ref !== branch) {
    try {
      const repo = into.permissions ? into : fields(await callApi(gh, repoRoute(github), signal));
      writable =
        repo.id === into.id &&
        !!repo.permissions &&
        fields(repo.permissions).push === true &&
        typeof repo.default_branch === 'string' &&
        ref !== repo.default_branch &&
        repo.archived !== true;
    } catch {
      signal?.throwIfAborted();
    }
  }
  const revision: PullRevision = {
    github,
    number,
    url,
    base: readSha(base.sha),
    head: readSha(head.sha),
    branch,
    ref,
    fork,
    open: value.state === 'open' && value.merged === false,
    writable,
  };
  return { revision, value };
}

async function changes(
  gh: Gh,
  address: PullAddress,
  paths: readonly string[] | undefined,
  count: unknown,
  omissions: string[],
  coverage: Pick<PullSnapshot, 'unreadable' | 'incomplete_list'>,
  signal?: AbortSignal,
): Promise<ReviewFile[]> {
  const rows = await listRows(gh, address.github, '/pulls/' + positive(address.number) + '/files', signal);
  const result: ReviewFile[] = [];
  let missing = 0,
    bytes = 0;
  for (const { filename, previous_filename: old, patch } of rows) {
    const path = text(filename),
      previous = old === undefined ? undefined : text(old);
    const skip = () => {
      missing++;
      for (const f of [path, previous]) if (f && inSources(f, paths)) (coverage.unreadable ??= []).push(f);
    };
    if (
      !inSources(path, paths) ||
      (previous !== undefined && !inSources(previous, paths)) ||
      typeof patch !== 'string' ||
      !patch
    ) {
      skip();
      continue;
    }
    const cost =
      Buffer.byteLength(patch) + Buffer.byteLength(path) * 2 + Buffer.byteLength(previous ?? '') + 24;
    if (bytes + cost > maxPatch) {
      skip();
      continue;
    }
    bytes += cost;
    result.push({ path, patch, ...(previous && { previous }) });
  }
  if (missing) omissions.push(`対象外、バイナリ、または差分が得られないファイルが ${missing} 件あります`);
  if (rows.length !== count || new Set(rows.map((r) => r.filename)).size !== rows.length) {
    coverage.incomplete_list = true;
    omissions.push('ファイル一覧の全件性を確認できません');
  }
  return result;
}
async function discussion(
  gh: Gh,
  { github, number }: PullAddress,
  paths: readonly string[] | undefined,
  ignore: readonly string[],
  omissions: string[],
  signal?: AbortSignal,
): Promise<ReviewPost[]> {
  const excluded = new Set(ignore),
    result: ReviewPost[] = [];
  let remaining = 48_000;
  const routes = [
    ['comment', '/issues/' + number + '/comments'],
    ['review', '/pulls/' + number + '/reviews'],
    ['line', '/pulls/' + number + '/comments'],
  ] as const;
  for (const [kind, route] of routes) {
    try {
      for (const row of await listRows(gh, github, route, signal)) {
        const id = kind + ':' + positive(row.id);
        if (excluded.has(id) || row.state === 'PENDING' || !row.body) continue;
        const path = row.path ? text(row.path) : undefined;
        if (path && !inSources(path, paths)) continue;
        const body = text(row.body).slice(0, Math.min(4000, remaining));
        if (body !== row.body && !omissions.includes('コメントを一部省略しました'))
          omissions.push('コメントを一部省略しました');
        if (!body) continue;
        remaining -= body.length;
        const author = row.user ? text(fields(row.user).login) : 'deleted';
        result.push({
          id,
          author,
          body,
          ...(path && { path }),
          ...(row.line ? { line: positive(row.line) } : {}),
          ...(row.in_reply_to_id ? { reply_to: 'line:' + positive(row.in_reply_to_id) } : {}),
          ...(row.commit_id ? { head: readSha(row.commit_id) } : {}),
        });
      }
    } catch {
      signal?.throwIfAborted();
      omissions.push('コメントを確認できません（' + kind + '）');
    }
  }
  return result;
}
async function checks(
  gh: Gh,
  { github, head }: PullRevision,
  signal?: AbortSignal,
): Promise<PullSnapshot['ci']> {
  try {
    const { data, errors } = fields(
      await callApi(gh, endpoint(github, 'graphql'), signal, {
        query:
          'query($owner:String!,$name:String!,$oid:GitObjectID!){repository(owner:$owner,name:$name){object(oid:$oid){...on Commit{oid statusCheckRollup{state}}}}}',
        variables: {
          owner: githubSite(github).name.split('/')[0],
          name: githubSite(github).name.split('/')[1],
          oid: head,
        },
      }),
    );
    const commit = fields(fields(fields(data).repository).object);
    if (errors || commit.oid !== head) return 'unknown';
    if (commit.statusCheckRollup === null) return 'none';
    const state = fields(commit.statusCheckRollup).state;
    if (state === 'SUCCESS') return 'success';
    if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
    if (state === 'FAILURE' || state === 'ERROR') return 'failure';
  } catch {
    signal?.throwIfAborted();
  }
  return 'unknown';
}
async function snapshot(
  gh: Gh,
  address: PullAddress,
  paths: readonly string[] | undefined,
  ignore: readonly string[],
  signal?: AbortSignal,
): Promise<PullSnapshot> {
  const { revision, value } = await read(gh, address, signal);
  const omissions: string[] = [];
  const coverage: Pick<PullSnapshot, 'unreadable' | 'incomplete_list'> = {};
  const [files, comments, ci] = await Promise.all([
    changes(gh, address, paths, value.changed_files, omissions, coverage, signal),
    discussion(gh, address, paths, ignore, omissions, signal),
    checks(gh, revision, signal),
  ]);
  const last = await read(gh, address, signal);
  if (
    JSON.stringify(last.revision) !== JSON.stringify(revision) ||
    value.body !== last.value.body ||
    value.title !== last.value.title
  )
    throw new GitHubError('changed');
  const body = text(value.body ?? '');
  if (body.length > 16000) omissions.push('PR 本文の末尾を省略しました');
  return {
    ...revision,
    ...coverage,
    title: text(value.title),
    body: body.slice(0, 16000),
    files,
    comments,
    ci,
    omissions: omissions.sort(),
  };
}

async function diagnose(gh: Gh, github: string, signal?: AbortSignal): Promise<RepositoryHealth> {
  const { url, host } = githubSite(github);
  const health: RepositoryHealth = {
    github,
    url,
    read: false,
    push: false,
    review: 'unknown',
    issues: false,
    advice: [],
  };
  try {
    const repo = fields(await callApi(gh, repoRoute(github), signal));
    if (!sameUrl(repo.html_url, url)) throw new GitHubError('renamed');
    health.read = true;
    health.issues = repo.has_issues === true;
    health.push = !!repo.permissions && fields(repo.permissions).push === true && repo.archived === false;
    if (!health.push) health.advice.push('書き込み権限を確認できないため、修正はパッチで受け取ってください');
    if (!health.issues) health.advice.push('Issue 機能を確認できません');
    if (host !== 'github.com') {
      const meta = fields(await callApi(gh, endpoint(github, 'meta'), signal));
      if (typeof meta.installed_version === 'string' && /^[0-9.]+$/.test(meta.installed_version))
        health.version = meta.installed_version;
    }
    await callApi(gh, repoRoute(github, '/pulls?per_page=1'), signal);
    await viewer(gh, github, signal);
    health.review = true;
    health.advice.push(
      '読み取りとログインを確認しました。投稿、ブランチ保護、更新 API の可否は実際の操作時に確認します',
    );
  } catch {
    signal?.throwIfAborted();
    health.advice.push('対象ホストの gh ログイン、権限、証明書、API の対応状況を確認してください');
  }
  return health;
}

export function reviewGateway(gh: Gh): ReviewGateway {
  const revision = async (a: PullAddress, s?: AbortSignal) => (await read(gh, a, s)).revision;
  return {
    append: (release, s) => appendRepair(gh, release, revision, s),
    findAppend: (release, s) => findRepair(gh, release, revision, s),
    diagnose: (github, s) => diagnose(gh, github, s),
    revision,
    snapshot: (a, p, i, s) => snapshot(gh, a, p, i, s),
    actor: (github, s) => viewer(gh, github, s),
    comment: (a, m, s) => submitComment(gh, a, m, s),
    findComment: (a, m, actor, s) => findComment(gh, a, m, actor, s),
  };
}
