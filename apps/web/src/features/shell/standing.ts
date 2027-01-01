// 一覧の 1 行で示す、今の状況と次にすること。操作の可否や、見ている人の権限は表さない。

import { nameOf, OUTPUT_KINDS } from '@/features/detail/labels';
import { read, say, text, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import { approvesOnPull } from '@/lib/publication';
import type { Stage, StandingCode, StandingGroup, TaskRow, TaskState } from '@/lib/types';

export type Mark = 'answer' | 'document' | 'pull' | 'alert' | 'pause' | 'moving' | 'done' | 'closed';

export type Guide = { status: string; next: string; mark: Mark };

/** 確認待ちから順に並べる。 */
export const groupNames: Readonly<Record<StandingGroup, Text>> = {
  attention: text('確認待ち', 'Needs attention'),
  active: text('進行中', 'In progress'),
  result: text('届いた成果', 'Results'),
  closed: text('終了', 'Closed'),
};

/** 名前だけでは、完了した依頼を含むように読める。 */
export const closedNote = text(
  '取り消しと、マージせずに閉じた PR',
  'Canceled tasks and PRs closed without merging',
);

export const groups = Object.keys(groupNames) as StandingGroup[];

/** 対訳のままの案内。guideOf が今の言語にする。 */
type Entry = { status: Text; next: Text; mark: Mark };

const guide = (mark: Mark, status: Text, next: Text): Entry => ({ status, next, mark });
const moving = (ja: string, en: string): Entry =>
  guide('moving', text(ja, en), text('今は操作不要', 'No action needed now'));

const viewRecord = text('記録を見る', 'View the record');
const checkPull = text('PR の状態を確認する', 'Check the PR status');
const checkOnGitHub = text('GitHub で PR を確認する', 'Check the PR on GitHub');
const checkCi = text('CI の結果を確認する', 'Check the CI results');
const openTask = text('依頼を開いて確認する', 'Open the task to check');

const guides: Readonly<Record<StandingCode, Entry>> = {
  question: guide(
    'answer',
    text('質問への回答を待っています', 'Waiting for an answer to a question'),
    text('質問に回答する', 'Answer the question'),
  ),
  unmet: guide(
    'answer',
    text('実施できない作業があり、回答を待っています', 'Some work cannot be done. Waiting for an answer'),
    text('進め方を回答する', 'Decide how to proceed'),
  ),
  proposal: guide(
    'document',
    text(
      '提案が届きました。承認するまで実装は始まりません',
      'A plan is ready. Implementation will not start until it is approved',
    ),
    text('提案を判断する', 'Decide on the plan'),
  ),
  work_conditions: guide(
    'document',
    text(
      '提案が届きました。実装前に作業条件の確認が必要です',
      'A plan is ready. Review the working conditions before implementation.',
    ),
    text('作業条件を確認する', 'Review working conditions'),
  ),
  proposal_only: guide(
    'document',
    text(
      '提案が届きました。この依頼では実装に進みません',
      'A plan is ready. This task will not go on to implementation',
    ),
    text('新しい依頼に引き継ぐ', 'Continue in a new task'),
  ),
  change_ready: guide(
    'document',
    text(
      '差分ができました。この画面での承認を待っています',
      'A diff is ready and waiting for approval in Sacty',
    ),
    text('差分を確認する', 'Review the diff'),
  ),
  needs_check: guide(
    'alert',
    text(
      '検証が足りず、運用者による検査の追加を待っています',
      'Not enough checks. Waiting for the operator to add some',
    ),
    text('検査の追加後に再確認する', 'Recheck after checks are added'),
  ),
  direction: guide(
    'alert',
    text('同じ再試行では先に進みません', 'Retrying the same way will not help'),
    text('直し方を指示する', 'Explain how to fix it'),
  ),
  failed: guide(
    'alert',
    text('処理に失敗しました', 'Processing failed'),
    text('理由を見て再試行する', 'See the reason and retry'),
  ),
  permission: guide(
    'alert',
    text('運用の許可が外れているため、止まっています', 'Stopped because a required permission was removed'),
    text('許可を確かめて再試行する', 'Check the permission and retry'),
  ),
  cleanup: guide(
    'alert',
    text('前の実行環境が残っています', 'The previous execution environment is still there'),
    text('実行環境を片付ける', 'Clean up the environment'),
  ),
  paused: guide(
    'pause',
    text('一時停止しています', 'Paused'),
    text('再開か取り消しを選ぶ', 'Choose to resume or cancel'),
  ),
  held: guide(
    'pause',
    text('この版の引き継ぎを停止しています', 'Sharing of this version is stopped'),
    text('停止した版を確認する', 'Check the stopped version'),
  ),
  publish_failed: guide(
    'alert',
    text('PR を作成・更新できていません', 'The PR could not be created or updated'),
    text('理由を見て対処する', 'See the reason and resolve it'),
  ),
  publish_unconfirmed: guide(
    'alert',
    text('PR に届いたかを確認できていません', 'Not confirmed whether the changes reached the PR'),
    text('PR の状態を照合する', 'Verify the PR status'),
  ),
  page_unconfirmed: guide(
    'alert',
    text('ページに反映できたかを確認できていません', 'Not confirmed whether the page was updated'),
    text('ページの反映を照合する', 'Verify the page update'),
  ),
  previous_merged: guide(
    'alert',
    text(
      'PR は前の版でマージ済みです。今回の修正は入っていません',
      'The PR was merged with the previous version. It does not include this fix',
    ),
    text('新しい依頼で続ける', 'Continue in a new task'),
  ),
  pull_unconfirmed: guide(
    'alert',
    text('PR の今の状態を確認できていません', 'The current PR status is not confirmed'),
    checkPull,
  ),
  pull_changed: guide(
    'alert',
    text('PR の内容が、発行した版と違います', 'The PR differs from the published version'),
    text('PR の変更を確認する', 'Check the PR changes'),
  ),
  pull_closed: guide(
    'closed',
    text('PR はマージされずに閉じられました', 'The PR was closed without merging'),
    viewRecord,
  ),
  pull_fix: guide(
    'alert',
    text('修正候補があります。PR にはまだ入っていません', 'A fix is proposed. It is not in the PR yet'),
    text('修正するかを決める', 'Decide whether to apply the fix'),
  ),
  ci_failed: guide('alert', text('PR の CI が失敗しています', 'CI is failing on the PR'), checkCi),
  // 指摘のないレビューの後に、含まれない投稿だけが残ることもある。どちらかは、この理由だけでは分からない。
  pull_attention: guide(
    'alert',
    text(
      'PR に、人の確認が要る指摘か、自動レビューで確かめていない投稿があります',
      'The PR has findings that need a person, or posts the automatic review did not cover',
    ),
    text('指摘と投稿を確認する', 'Check the findings and posts'),
  ),
  review_incomplete: guide(
    'alert',
    text('PR のレビューを終えられていません', 'The PR review could not be completed'),
    text('レビューの状況を確認する', 'Check the review status'),
  ),
  pull_undrafted: guide(
    'pull',
    text(
      '下書きが解除され、自動のレビューと修正は行いません',
      'No longer a draft, so automatic review and fixes are off',
    ),
    checkOnGitHub,
  ),
  pull_unreviewed: guide(
    'pull',
    text('PR の今の版には、レビュー結果がありません', 'The current version of the PR has no review result'),
    checkPull,
  ),
  // ここからの 5 つは、採用しなかった指摘や助言が残っていても届く。指摘が 1 つもないとは書かない。
  posts_unconfirmed: guide(
    'pull',
    text(
      '自動レビューに要対応の指摘はありませんが、PR の投稿の一部を確認できていません',
      'The automatic review has no findings that require action, but some PR posts are not confirmed',
    ),
    text('PR の投稿を確認する', 'Check the PR posts'),
  ),
  ci_pending: guide(
    'pull',
    text(
      '自動レビューに要対応の指摘はありません。PR の CI は実行中です',
      'The automatic review has no findings that require action. CI is running on the PR',
    ),
    checkCi,
  ),
  ci_unknown: guide(
    'pull',
    text(
      '自動レビューに要対応の指摘はありませんが、PR の CI の結果を確認できていません',
      'The automatic review has no findings that require action, but the PR’s CI result is not confirmed',
    ),
    checkCi,
  ),
  ci_none: guide(
    'pull',
    text(
      '自動レビューに要対応の指摘はありませんが、CI の報告がありません',
      'The automatic review has no findings that require action, but no CI was reported',
    ),
    checkOnGitHub,
  ),
  pull_ready: guide(
    'pull',
    text(
      '自動レビューに要対応の指摘はなく、CI は成功しています',
      'The automatic review has no findings that require action, and CI passed',
    ),
    checkOnGitHub,
  ),
  unknown: guide(
    'alert',
    text('この版の画面では状態を判別できません', 'This version of the console cannot tell the status'),
    openTask,
  ),
  working: moving('処理を進めています', 'Working on it'),
  pull_created: moving(
    'PR に反映しました。自動の確認を待っています',
    'The PR has the changes. Waiting for automatic checks',
  ),
  pull_reviewing: moving('PR を自動でレビューしています', 'Reviewing the PR automatically'),
  revising: moving(
    '同じ PR を修正しています。PR には前の版が残っています',
    'Revising the same PR. It still has the previous version',
  ),
  publishing: moving('PR への反映を進めています', 'Sending the changes to the PR'),
  delivered: guide(
    'document',
    text('成果が届きました', 'A result is ready'),
    text('成果を読む', 'Read the result'),
  ),
  merged: guide(
    'done',
    text(
      '発行した版の PR のマージを確認しました',
      'Confirmed that the PR was merged with the published version',
    ),
    viewRecord,
  ),
  approved: guide(
    'document',
    text('この画面で承認済みです', 'Approved in Sacty'),
    text('受け取り方を見る', 'See how to get the changes'),
  ),
  published: guide(
    'pull',
    text(
      'PR を作成済みです。マージされたかは確認していません',
      'The PR was created. Sacty has not checked whether it was merged',
    ),
    viewRecord,
  ),
  canceled: guide('closed', text('取り消しました', 'Canceled'), viewRecord),
};

// 同じ理由でも、処理が続いている間は人の操作を求めない。
const meanwhile: Partial<Record<StandingCode, Entry>> = {
  pull_fix: moving(
    '修正候補の自動修正を待っています。PR にはまだ入っていません',
    'Waiting for the proposed fix to be applied automatically. It is not in the PR yet',
  ),
  previous_merged: moving(
    'PR は前の版でマージ済みです。今の処理の結果は、この PR には入りません',
    'The PR was merged with the previous version. The current work will not go into this PR',
  ),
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

/** PR の状況を伝える理由。案内だけで、GitHub で確かめる依頼だと分かる。 */
const aboutPull: ReadonlySet<StandingCode | undefined> = new Set<StandingCode | undefined>([
  ...onVersion,
  'publish_failed',
  'publish_unconfirmed',
  'previous_merged',
  'pull_unconfirmed',
  'pull_changed',
  'pull_closed',
  'pull_fix',
  'pull_created',
  'pull_reviewing',
  'revising',
  'publishing',
  'merged',
  'published',
]);

// 新しい版のサービスが返した、知らない理由。区分だけで言えることを示し、成功とは書かない。
const plain: Readonly<Record<StandingGroup, Entry>> = {
  attention: guide('alert', text('確認が必要です', 'Needs checking'), openTask),
  active: moving('処理を進めています', 'Working on it'),
  result: guide(
    'document',
    text('処理が終わりました', 'Processing has finished'),
    text('結果を確認する', 'Check the result'),
  ),
  closed: guide('closed', text('終了しました', 'Closed'), viewRecord),
};

// 作業環境の選択は短い準備なので、工程の名前を出さない。
const running: Readonly<Record<Exclude<Stage, 'choose'>, Text>> = {
  respond: text('相談中です', 'Working on a response'),
  plan: text('要件・設計中です', 'Working on requirements and design'),
  replan: text('分担の見直し中です', 'Reassigning the work'),
  implement: text('実装中です', 'Implementing'),
  verify: text('検証中です', 'Running checks'),
  review: text('レビュー中です', 'Reviewing'),
  observe: text('観測中です', 'Observing the changes'),
  decide: text('総合判断中です', 'Making the overall decision'),
};

const waits: Partial<Record<TaskState, Text>> = {
  queued: text('開始を待っています', 'Waiting to start'),
  cleaning: text('結果を保存しています', 'Saving the results'),
  stopping: text('停止しています', 'Stopping'),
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

/** 今の言語の案内。 */
export function guideOf(row: TaskRow): Guide {
  const { code } = standingOf(row);
  const group = groupOf(row);
  const known = lookup(guides, code) ?? plain[group];
  const entry = (group === 'active' ? lookup(meanwhile, code) : undefined) ?? known;
  return { status: statusOf(row, code, entry), next: read(entry.next), mark: entry.mark };
}

function statusOf(row: TaskRow, code: StandingCode | undefined, entry: Entry): string {
  const status = read(entry.status);
  if (code === 'working') {
    const stage = row.state === 'running' ? lookup(running, row.stage) : undefined;
    return read(stage ?? lookup(waits, row.state) ?? status);
  }
  if (code === 'delivered') return deliveredStatus(row);
  // 誰が求めた更新か、何が直ったかは、行からは分からない。印がなくても、初回とは書かない。
  if (row.pr_updated && onVersion.has(code)) return say(`更新後の PR です。${status}`, `Updated PR. ${status}`);
  return status;
}

function deliveredStatus(row: TaskRow): string {
  const latest = row.outputs?.at(-1);
  const kind = nameOf(OUTPUT_KINDS, latest?.kind, say('成果', 'Result'));
  const status = say(`${kind}が届きました`, `${kind} is ready`);
  if (!latest?.withdrawn) return status;
  return say(`${status}。引き継ぎは停止しています`, `${status}. Sharing is stopped`);
}

/**
 * 差分の承認を GitHub で行うと、差分ができる前から示すか。
 * 調査や相談だけで終わり得る工程と、終わった依頼、すでに PR の状況を示している行には付けない。
 */
export function showsPullMethod(row: TaskRow): boolean {
  if (!approvesOnPull(row) || ['canceled', 'delivered'].includes(row.state)) return false;
  if (['choose', 'respond'].includes(row.stage)) return false;
  return !aboutPull.has(standingOf(row).code);
}
