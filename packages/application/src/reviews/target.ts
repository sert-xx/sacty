import { digest } from '@sacty/contracts/digest';
import { githubLink, githubSite, validGithubId } from '@sacty/contracts/github';
import type { PullAddress, ReviewRequest, PullSnapshot } from '@sacty/contracts/reviews';
import { isStoreError } from '@sacty/contracts/store';
import type { Task } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { ApplicationError, callPort } from '../errors.js';
import { openRequest, type Opened } from '../intake/open.js';
import { sourceWithdrawal, within } from '@sacty/domain/project';
import type { ReviewGateway, Settings } from '../ports.js';
import type { Dependencies } from '../service.js';

export function gateway({ github }: Pick<Dependencies, 'github'>): ReviewGateway {
  if (!github.reviews) throw new ApplicationError('settings', 'PRのレビュー接続がありません');
  return github.reviews;
}
export function parsePull(url: string): PullAddress {
  const link = githubLink(url, 'pull');
  if (!link || link.number > 2147483647)
    throw new ApplicationError(
      'invalid',
      'PR の URL は https://ホスト/所有者/リポジトリ/pull/番号 の形で指定してください',
    );
  return link;
}
export interface ReviewPlace {
  settings: Settings;
  opened: Opened;
  github: string;
  paths?: string[];
  target?: string;
}

/** Read the registration before the first GitHub request. A fork contributes data only. */
export async function resolveReview(
  deps: Dependencies,
  request: Omit<ReviewRequest, 'url'>,
  expected?: string,
  signal?: AbortSignal,
): Promise<ReviewPlace> {
  const { project, target, backend, preview } = request;
  const settings = await deps.settings(signal);
  if (!project) throw new ApplicationError('invalid', 'プロジェクトを選択してください');
  const opened = await openRequest(
    deps,
    settings.config,
    { project, mode: 'ask', title: 'PR レビュー', request: 'PR の差分を調べてください', backend, preview },
    signal,
  );
  const { project: direct, registered } = opened.place;
  const matches = (id: string) => !expected || expected.toLowerCase() === id.toLowerCase();
  if (!registered) {
    if (target || !direct.github || !matches(direct.github))
      throw new ApplicationError('scope', 'PR の対象は指定したプロジェクトにありません');
    return { settings, opened, github: direct.github, paths: direct.source_paths };
  }
  const options = Object.entries({ ...registered.access?.github, ...registered.access?.inspect_only }).filter(
    ([name, id]) => (!target || name === target) && matches(id),
  );
  if (options.length !== 1)
    throw new ApplicationError(
      'scope',
      'PR の対象を一意に確認できません。repositories.yaml と git_access の登録を確認し、対象を選んでください',
    );
  const [name, github] = options[0];
  const chosen = lookup(registered.definition.definition.targets, name);
  if (!chosen || !validGithubId(github, settings.config.git_access?.github_hosts ?? []))
    throw new ApplicationError('scope');
  return { settings, opened, github, target: name, paths: chosen.source_paths };
}

export async function confirmReview(
  deps: Dependencies,
  task: Task,
  signal?: AbortSignal,
): Promise<ReviewPlace> {
  const review = task.external_review;
  if (!review) throw new ApplicationError('invalid', '他者の PR レビューではありません');
  const pinned = await deps.tasks.pinned(task);

  const place = await resolveReview(
    deps,
    { project: task.input.project, target: review.target, backend: task.input.backend },
    review.github,
    signal,
  );
  if (
    sourceWithdrawal(task, pinned, place.settings) ||
    place.target !== review.target ||
    !within(review.paths, place.paths)
  )
    throw new ApplicationError('scope', 'レビューの参照範囲が変更されています');
  // An expanded grant must not widen the PR diff or invalidate a prior posting.
  return { ...place, paths: review.paths };
}
export function reviewAddress({ github, number }: PullAddress): string {
  return githubSite(github).url + '/pull/' + number;
}

export async function currentPacket(
  deps: Dependencies,
  task: Task,
  signal?: AbortSignal,
): Promise<PullSnapshot> {
  const { paths } = await confirmReview(deps, task, signal);
  const review = task.external_review;
  if (!review) throw new ApplicationError('snapshot');
  const ignored = review.rounds.flatMap((r) => r.publication?.receipt?.ids ?? []);
  return callPort(() => gateway(deps).snapshot(review, paths, ignored, signal), signal);
}

export async function owner(
  deps: Dependencies,
  address: PullAddress,
  signal?: AbortSignal,
): Promise<Task | undefined> {
  const url = reviewAddress(address).toLowerCase();
  try {
    const id = await deps.store.objectOwner('pull-owner/' + digest(url));
    const { task } = await deps.tasks.get(id);
    if (task.published_url?.toLowerCase() !== url) throw new ApplicationError('snapshot');
    return task;
  } catch (error) {
    if (!isStoreError(error, 'not_found')) throw error;
  }
  // Older publications predate the receipt. Only a Sacty branch can belong to one of them.
  const revision = await callPort(() => gateway(deps).revision(address, signal), signal);
  const prefix = /^feat\/issue-\d+-sacty-([a-f0-9]{16})$/.exec(revision.ref)?.[1];
  if (!prefix || revision.fork) return undefined;
  const records = await deps.store.scan(prefix, 2);
  for (const record of records) {
    if (!record.id.startsWith(prefix)) continue;
    const { task } = await deps.tasks.get(record.id);
    if (task.published_url?.toLowerCase() === url) return task;
    if (task.github?.toLowerCase() === address.github.toLowerCase() && task.state === 'publishing')
      throw new ApplicationError('conflict', '元の依頼で公開結果を照合してください');
  }
  return undefined;
}
