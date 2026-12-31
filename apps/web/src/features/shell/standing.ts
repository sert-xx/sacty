// 一覧の 1 行で示す、今の状況と次にすること。操作の可否や、見ている人の権限は表さない。

import { nameOf, OUTPUT_KINDS } from '@/features/detail/labels';
import { lookup } from '@/lib/lookup';
import { approvesOnPull } from '@/lib/publication';
import type { Stage, StandingCode, StandingGroup, TaskRow, TaskState } from '@/lib/types';

export type Mark = 'answer' | 'document' | 'pull' | 'alert' | 'pause' | 'moving' | 'done' | 'closed';

export type Guide = { status: string; next: string; mark: Mark };

/** 確認待ちから順に並べる。 */
export const groupNames: Readonly<Record<StandingGroup, string>> = {
  attention: '確認待ち',
  active: '進行中',
  result: '届いた成果',
  closed: '終了',
};

/** 名前だけでは、完了した依頼を含むように読める。 */
export const closedNote = '取り消しと、マージせずに閉じた PR';

export const groups = Object.keys(groupNames) as StandingGroup[];

const guide = (mark: Mark, status: string, next: string): Guide => ({ status, next, mark });
const moving = (status: string): Guide => guide('moving', status, '今は操作不要');

const guides: Readonly<Record<StandingCode, Guide>> = {
  question: guide('answer', '質問への回答を待っています', '質問に回答する'),
  unmet: guide('answer', '実施できない作業があり、回答を待っています', '進め方を回答する'),
  proposal: guide('document', '提案が届きました。承認するまで実装は始まりません', '提案を判断する'),
  proposal_only: guide('document', '提案が届きました。この依頼では実装に進みません', '新しい依頼に引き継ぐ'),
  change_ready: guide('document', '差分ができました。この画面での承認を待っています', '差分を確認する'),
  needs_check: guide('alert', '検証が足りず、運用者による検査の追加を待っています', '検査の追加後に再確認する'),
  direction: guide('alert', '同じ再試行では先に進みません', '直し方を指示する'),
  failed: guide('alert', '処理に失敗しました', '理由を見て再試行する'),
  permission: guide('alert', '運用の許可が外れているため、止まっています', '許可を確かめて再試行する'),
  cleanup: guide('alert', '前の実行環境が残っています', '実行環境を片付ける'),
  paused: guide('pause', '一時停止しています', '再開か取り消しを選ぶ'),
  held: guide('pause', 'この版の引き継ぎを停止しています', '停止した版を確認する'),
  publish_failed: guide('alert', 'PR を作成・更新できていません', '理由を見て対処する'),
  publish_unconfirmed: guide('alert', 'PR に届いたかを確認できていません', 'PR の状態を照合する'),
  page_unconfirmed: guide('alert', 'ページに反映できたかを確認できていません', 'ページの反映を照合する'),
  previous_merged: guide(
    'alert',
    'PR は前の版でマージ済みです。今回の修正は入っていません',
    '新しい依頼で続ける',
  ),
  pull_unconfirmed: guide('alert', 'PR の今の状態を確認できていません', 'PR の状態を確認する'),
  pull_changed: guide('alert', 'PR の内容が、発行した版と違います', 'PR の変更を確認する'),
  pull_closed: guide('closed', 'PR はマージされずに閉じられました', '記録を見る'),
  pull_fix: guide('alert', '修正候補があります。PR にはまだ入っていません', '修正するかを決める'),
  ci_failed: guide('alert', 'PR の CI が失敗しています', 'CI の結果を確認する'),
  // 指摘のないレビューの後に、含まれない投稿だけが残ることもある。どちらかは、この理由だけでは分からない。
  pull_attention: guide(
    'alert',
    'PR に、人の確認が要る指摘か、自動レビューで確かめていない投稿があります',
    '指摘と投稿を確認する',
  ),
  review_incomplete: guide('alert', 'PR のレビューを終えられていません', 'レビューの状況を確認する'),
  pull_undrafted: guide(
    'pull',
    '下書きが解除され、自動のレビューと修正は行いません',
    'GitHub で PR を確認する',
  ),
  pull_unreviewed: guide('pull', 'PR の今の版には、レビュー結果がありません', 'PR の状態を確認する'),
  // ここからの 5 つは、採用しなかった指摘や助言が残っていても届く。指摘が 1 つもないとは書かない。
  posts_unconfirmed: guide(
    'pull',
    '自動レビューに要対応の指摘はありませんが、PR の投稿の一部を確認できていません',
    'PR の投稿を確認する',
  ),
  ci_pending: guide(
    'pull',
    '自動レビューに要対応の指摘はありません。PR の CI は実行中です',
    'CI の結果を確認する',
  ),
  ci_unknown: guide(
    'pull',
    '自動レビューに要対応の指摘はありませんが、PR の CI の結果を確認できていません',
    'CI の結果を確認する',
  ),
  ci_none: guide(
    'pull',
    '自動レビューに要対応の指摘はありませんが、CI の報告がありません',
    'GitHub で PR を確認する',
  ),
  pull_ready: guide('pull', '自動レビューに要対応の指摘はなく、CI は成功しています', 'GitHub で PR を確認する'),
  unknown: guide('alert', 'この版の画面では状態を判別できません', '依頼を開いて確認する'),
  working: moving('処理を進めています'),
  pull_created: moving('PR に反映しました。自動の確認を待っています'),
  pull_reviewing: moving('PR を自動でレビューしています'),
  revising: moving('同じ PR を修正しています。PR には前の版が残っています'),
  publishing: moving('PR への反映を進めています'),
  delivered: guide('document', '成果が届きました', '成果を読む'),
  merged: guide('done', '発行した版の PR のマージを確認しました', '記録を見る'),
  approved: guide('document', 'この画面で承認済みです', '受け取り方を見る'),
  published: guide('pull', 'PR を作成済みです。マージされたかは確認していません', '記録を見る'),
  canceled: guide('closed', '取り消しました', '記録を見る'),
};

// 同じ理由でも、処理が続いている間は人の操作を求めない。
const meanwhile: Partial<Record<StandingCode, Guide>> = {
  pull_fix: moving('修正候補の自動修正を待っています。PR にはまだ入っていません'),
  previous_merged: moving('PR は前の版でマージ済みです。今の処理の結果は、この PR には入りません'),
};

// PR にある今の版を、人が確かめる理由。更新後の版なら、そのことも添える。
// 未反映の修正候補、照合できない PR、違う内容の PR、引き継ぎの停止は、その注意だけを示すので含めない。
const onVersion: ReadonlySet<StandingCode | undefined> = new Set<StandingCode>([
  'ci_failed',
  'pull_attention',
  'review_incomplete',
  'pull_undrafted',
  'pull_unreviewed',
  'posts_unconfirmed',
  'ci_pending',
  'ci_unknown',
  'ci_none',
  'pull_ready',
]);

// 新しい版のサービスが返した、知らない理由。区分だけで言えることを示し、成功とは書かない。
const plain: Readonly<Record<StandingGroup, Guide>> = {
  attention: guide('alert', '確認が必要です', '依頼を開いて確認する'),
  active: moving('処理を進めています'),
  result: guide('document', '処理が終わりました', '結果を確認する'),
  closed: guide('closed', '終了しました', '記録を見る'),
};

// 作業環境の選択は短い準備なので、工程の名前を出さない。
const stages: Readonly<Record<Exclude<Stage, 'choose'>, string>> = {
  respond: '相談',
  plan: '要件・設計',
  replan: '分担の見直し',
  implement: '実装',
  verify: '検証',
  review: 'レビュー',
  observe: '観測',
  decide: '総合判断',
};

const waits: Partial<Record<TaskState, string>> = {
  queued: '開始を待っています',
  cleaning: '結果を保存しています',
  stopping: '停止しています',
};

type Placed = { group: StandingGroup; code?: StandingCode };

// 前の版のサービスは standing を返さない。状態だけで言えることに絞り、ほかは確認待ちに置く。
const earlier: Partial<Record<TaskState, Placed>> = {
  queued: { group: 'active', code: 'working' },
  running: { group: 'active', code: 'working' },
  cleaning: { group: 'active', code: 'working' },
  stopping: { group: 'active', code: 'working' },
  proposal: { group: 'attention', code: 'proposal' },
  paused: { group: 'attention', code: 'paused' },
  delivered: { group: 'result', code: 'delivered' },
  canceled: { group: 'closed', code: 'canceled' },
};
const earlierHere: Partial<Record<TaskState, Placed>> = {
  ready: { group: 'attention', code: 'change_ready' },
  approved: { group: 'result', code: 'approved' },
  published: { group: 'result', code: 'published' },
};

function standingOf(row: TaskRow): Placed {
  if (row.standing) return row.standing;
  if (approvesOnPull(row) && row.state === 'published' && row.pr_status === 'merged') {
    return { group: 'result', code: 'merged' };
  }
  const here = approvesOnPull(row) ? undefined : lookup(earlierHere, row.state);
  return here ?? lookup(earlier, row.state) ?? { group: 'attention' };
}

/** 知らない区分は、見落とさないように確認待ちに置く。 */
export function groupOf(row: TaskRow): StandingGroup {
  const { group } = standingOf(row);
  return Object.hasOwn(groupNames, group) ? group : 'attention';
}

export function guideOf(row: TaskRow): Guide {
  const { code } = standingOf(row);
  const group = groupOf(row);
  const found = lookup(guides, code) ?? plain[group];
  if (code === 'working') {
    const stage = row.state === 'running' ? lookup(stages, row.stage) : undefined;
    return { ...found, status: stage ? `${stage}中です` : (lookup(waits, row.state) ?? found.status) };
  }
  if (code === 'delivered') return delivered(row, found);
  // 誰が求めた更新か、何が直ったかは、行からは分からない。印がなくても、初回とは書かない。
  if (row.pr_updated && onVersion.has(code)) return { ...found, status: `更新後の PR です。${found.status}` };
  return (group === 'active' ? lookup(meanwhile, code) : undefined) ?? found;
}

function delivered(row: TaskRow, found: Guide): Guide {
  const latest = row.outputs?.at(-1);
  const status = `${nameOf(OUTPUT_KINDS, latest?.kind, '成果')}が届きました`;
  return { ...found, status: latest?.withdrawn ? `${status}。引き継ぎは停止しています` : status };
}

/**
 * 差分の承認を GitHub で行うと、差分ができる前から示すか。
 * 調査や相談だけで終わり得る工程と、終わった依頼、すでに PR の状況を示している行には付けない。
 */
export function showsPullMethod(row: TaskRow): boolean {
  if (!approvesOnPull(row) || ['canceled', 'delivered'].includes(row.state)) return false;
  if (['choose', 'respond'].includes(row.stage)) return false;
  const { status, next } = guideOf(row);
  return !`${status}${next}`.includes('PR');
}
