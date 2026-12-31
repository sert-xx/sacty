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

/**
 * 発行済みの PR を、修正した版で更新する途中か。PR には前に発行した版が残っている。
 * 更新を終えた後、取り消した後、前の版がマージされた後は含まない。一覧の行には、見分ける項目がない。
 */
export const updatesPull = (task: Pick<Task, 'pr_first' | 'pr_previous' | 'problem' | 'state'>): boolean =>
  approvesOnPull(task) &&
  task.pr_previous !== undefined &&
  !['published', 'canceled'].includes(task.state) &&
  !previousMerged(task);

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
