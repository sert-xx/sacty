// 人の修正依頼で更新した PR で、指摘と返答を「PR の確認状況」より先に示してよいかの判定。
// 迷うときは先に示さず、確かめる理由を先に読んでもらう。

import { isHeld } from '@/features/actions/available';
import { reviewsPull } from '@/lib/publication';
import { running } from './model';
import { hasUnjudged, type OpenPull, openPull } from './open-pull';
import type { DetailView } from './types';

/** 先に知るべきことが、案内の文だけで伝わる状況。ほかの状況の理由は「PR の確認状況」にある。 */
const TOLD: ReadonlySet<OpenPull['code']> = new Set<OpenPull['code']>([
  'pull_ready',
  'pull_created',
  'ci_failed',
  'ci_pending',
  'ci_unknown',
  'ci_none',
]);

/**
 * 発行済みの PR に人が修正を依頼し、その返答の版が PR に入っているか。
 * 依頼の後に自動の修正へ進んだ版では、サーバーが exchange を返さない。
 */
function answered({ exchange, task: t }: DetailView): boolean {
  const issued = t.candidate !== undefined && t.pr_head !== undefined;
  return issued && t.pr_previous !== undefined && exchange?.latest !== undefined;
}

export function leadsWithReply(view: DetailView): boolean {
  const { pull_posts: posts, task: t } = view;
  if (!answered(view) || isHeld(view)) return false;
  if (reviewsPull(t)) return running(t);
  const code = openPull(view)?.code;
  if (code === undefined || !TOLD.has(code)) return false;
  // サーバーは CI の失敗を先に返す。レビューの保留や、確かめていない投稿も残っていれば、その理由を先に示す。
  const { pr_feed: feed, pr_head: head, pr_review: review } = t;
  const clear = review?.head === head && review?.phase === 'clear';
  return code !== 'ci_failed' || (clear && !feed?.partial && !hasUnjudged(posts));
}
