import { lookup } from '@/lib/lookup';
import type { Task, TaskRow } from '@/lib/types';

/** 段階を決める項目。一覧の行も詳細の依頼も渡せる。 */
type Published = Pick<TaskRow, 'pr_first' | 'pr_status' | 'problem' | 'state'>;

// 公開の応答を受け取れず、GitHub に届いたかが分からない状態。
// 通信中も state は同じ publishing なので、記録された問題で見分ける。
export function publishUnconfirmed({ state, problem }: Pick<Published, 'state' | 'problem'>): boolean {
  return state === 'publishing' && problem?.code === 'publish_unconfirmed';
}

/** 差分の承認を GitHub の PR で行う依頼か。受付時に固定される。提案の承認は、どちらの方式でも画面で行う。 */
export const approvesOnPull = ({ pr_first }: Pick<Task, 'pr_first'>): boolean => pr_first === true;

/**
 * 修正を反映する前に、前に発行した版がマージされたと確かめたか。PR は修正版を受け取れない。
 * 記録は取り消した後も残る。修正版は、承認も納品もされていない。
 */
export const previousMerged = ({ pr_first, problem }: Pick<Published, 'pr_first' | 'problem'>): boolean =>
  pr_first === true && problem?.code === 'previous_merged';

type Reviewed = Pick<Task, 'pr_first' | 'pr_head' | 'pr_review' | 'state'>;

/**
 * 発行した版のまま、PR の内容をレビューする工程の途中か。差分も PR も変わらない。
 * レビューから修正に進むと applied になるので、更新の途中とは重ならない。
 */
export const reviewsPull = (task: Reviewed): boolean =>
  approvesOnPull(task) &&
  task.pr_head !== undefined &&
  task.pr_review?.head === task.pr_head &&
  task.pr_review.phase !== 'applied' &&
  !['published', 'canceled'].includes(task.state);

/**
 * 発行済みの PR を、修正した版で更新する途中か。PR には前に発行した版が残っている。
 * 更新を終えた後、取り消した後、前の版がマージされた後は含まない。一覧の行には、見分ける項目がない。
 */
export const updatesPull = (task: Reviewed & Pick<Task, 'pr_previous' | 'problem'>): boolean =>
  approvesOnPull(task) &&
  task.pr_previous !== undefined &&
  !['published', 'canceled'].includes(task.state) &&
  !previousMerged(task) &&
  !reviewsPull(task);

/**
 * 修正が止まっている間に、前に発行した版がマージされたと確かめたか。記録は再開や取り消しの後も残る。
 * previousMerged と違い、止まった理由と使える操作は変わらない。
 */
export const mergedMeanwhile = (
  task: Pick<Task, 'pr_feed' | 'pr_first' | 'pr_head' | 'pr_previous' | 'state'>,
): boolean =>
  approvesOnPull(task) &&
  task.state !== 'published' &&
  task.pr_head === undefined &&
  task.pr_previous !== undefined &&
  task.pr_feed?.status === 'merged' &&
  task.pr_feed.head === task.pr_previous;

/**
 * 前の版がマージ済みなのに、その修正が残っているか。続けられる操作があっても、同じ PR には反映できない。
 * 修正を反映できないと確定した後の previousMerged と、取り消した後は含まない。
 */
export const revisesMerged = (task: Task): boolean => updatesPull(task) && mergedMeanwhile(task);

/**
 * 合格した版の誤りを直せる場所。
 * task では、不採用にした後も修正を依頼できる。pull では発行した版が PR にあり、不採用にすると、
 * 再開するまで同じ PR を直せない。none では、この依頼の修正を反映する先がない。
 */
export type CorrectionPath = 'task' | 'pull' | 'none';

export function correctionPath(task: Task): CorrectionPath {
  const { pr_status, state } = task;
  if (state === 'canceled' || previousMerged(task) || mergedMeanwhile(task)) return 'none';
  if (state === 'published' && (!approvesOnPull(task) || pr_status === 'merged')) return 'none';
  const issued = state === 'published' || state === 'publishing' || reviewsPull(task);
  return approvesOnPull(task) && issued ? 'pull' : 'task';
}

/**
 * PR の自動確認に失敗したままか。画面にある PR の状態は、成功も含めて、最後に確かめた時点のものになる。
 * 自動で確かめない段階とマージの後は、残った記録があっても今のことを示さない。
 */
export function watchFailed(task: Task): boolean {
  if (!approvesOnPull(task) || !task.pr_watch_failed) return false;
  if (task.state === 'published') return task.pr_status !== 'merged';
  const stopped = ['ready', 'blocked', 'paused', 'publishing'].includes(task.state);
  return stopped && updatesPull(task) && !mergedMeanwhile(task);
}

/**
 * 開いている PR で、次に動くもの。person は人が GitHub で確かめる番、review は今の版のレビュー結果待ち、
 * repair は修正候補の反映待ち。どれも承認やマージの可否は示さない。
 */
export type PullTurn = 'person' | 'review' | 'repair';

/** 発行した版のまま、PR の下書きが解除されたか。自動のレビューと修正、修正の依頼は、下書きに戻すまで始まらない。 */
export const draftLifted = ({ pr_feed: feed, pr_head: head }: Pick<Task, 'pr_feed' | 'pr_head'>): boolean =>
  head !== undefined && feed?.head === head && !feed.draft;

/** 開いている PR に、今の版のレビューが出した修正候補が、まだ入っていないか。 */
export const lacksRepair = (task: Task): boolean =>
  pullPhase(task) === 'open' &&
  task.pr_head !== undefined &&
  task.pr_review?.head === task.pr_head &&
  task.pr_review.phase === 'fix';

/** 開いた PR でなければ null。下書きを解除した後と、PR を確かめ直せない間は、自動の処理を待たせない。 */
export function pullTurn(task: Task): PullTurn | null {
  if (pullPhase(task) !== 'open') return null;
  if (draftLifted(task) || watchFailed(task)) return 'person';
  if (task.pr_head === undefined || task.pr_review?.head !== task.pr_head) return 'review';
  return lacksRepair(task) ? 'repair' : 'person';
}

export type PullPhase =
  | 'waiting'
  | 'failed'
  | 'overtaken'
  | 'publishing'
  | 'unconfirmed'
  | 'open'
  | 'changed'
  | 'closed'
  | 'merged'
  | 'unknown';

const LOOKED_UP: Readonly<Record<NonNullable<Task['pr_status']>, PullPhase>> = {
  open: 'open',
  changed: 'changed',
  closed: 'closed',
  merged: 'merged',
};

/**
 * PR で承認する依頼の、検証を終えた後の段階。ほかの方式と、検証を終える前は null。
 * マージを確かめた merged だけが完了で、知らない状態を完了や確認待ちに見せない。
 */
export function pullPhase(task: Published): PullPhase | null {
  if (!approvesOnPull(task)) return null;
  switch (task.state) {
    case 'ready':
    case 'approved':
      if (previousMerged(task)) return 'overtaken';
      return task.problem ? 'failed' : 'waiting';
    case 'publishing':
      return publishUnconfirmed(task) ? 'unconfirmed' : 'publishing';
    case 'published':
      // 作成した直後は、まだ照合していないので省略される。
      return lookup(LOOKED_UP, task.pr_status ?? 'open') ?? 'unknown';
    default:
      return null;
  }
}
