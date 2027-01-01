// 開いている PR の、今の版について言えること。題名、PR の案内、操作の欄が同じ言葉を使う。
// 状況の判定はサーバーの standing に任せ、ここでは安全な側に倒すことだけを足す。
// 操作の可否は表さない。引き継ぎの停止と参照元の警告は、使う側が先に確かめる。

import { read, type Text, text } from '@/lib/locale';
import { draftLifted, lacksRepair, pullPhase, pullTurn, watchFailed } from '@/lib/publication';
import type { Detail, PostReason, StandingCode } from '@/lib/types';
import type { Tone } from './labels';

type OpenCode = Extract<
  StandingCode,
  | 'pull_created'
  | 'pull_unreviewed'
  | 'pull_unconfirmed'
  | 'pull_fix'
  | 'pull_attention'
  | 'pull_undrafted'
  | 'pull_ready'
  | 'review_incomplete'
  | 'posts_unconfirmed'
  | 'ci_failed'
  | 'ci_pending'
  | 'ci_unknown'
  | 'ci_none'
  | 'unknown'
>;

interface OpenText<T = string> {
  /** 題名の横に出す短い名前。 */
  label: T;
  tone: Tone;
  /** 案内の見出し。操作の欄にも同じ文を出す。 */
  title: T;
  body: T;
  /** 指摘への返答を先に示す版で、body の代わりに開いて示す文と、続け方に移す文。 */
  revised?: { body: T; more: T };
}

export interface OpenPull extends OpenText {
  code: OpenCode;
}

const MERGE = text(
  '問題がなければ、GitHub で下書きを解除し、PR をマージすると完了です。Approve だけでは完了になりません。',
  'If you find no problems, mark the PR as ready for review on GitHub and merge it to complete this task. An Approve alone does not complete it.',
);
const BY_HAND = text('自動ではマージしません。', 'Sacty does not merge the PR automatically.');

/** マージに進めると書くのは pull_ready だけ。ほかは、先に確かめることか、待つ理由を書く。 */
const OPEN_PULLS: Readonly<Record<OpenCode, OpenText<Text>>> = {
  pull_ready: {
    label: text('GitHub で判断', 'Decide on GitHub'),
    tone: 'active',
    title: text('GitHub の PR で差分を確認してください', 'Review the changes in the PR on GitHub'),
    body: text(
      `レビューに要対応の指摘はなく、CI は成功しています。どちらも承認ではありません。${MERGE.ja}${BY_HAND.ja}`,
      `The automated review has no findings that need action, and CI passed. Neither is an approval. ${MERGE.en} ${BY_HAND.en}`,
    ),
    // レビューと CI の結果は「PR の確認状況」で読める。
    revised: { body: MERGE, more: BY_HAND },
  },
  pull_created: {
    label: text('自動の確認待ち', 'Awaiting automated review'),
    tone: 'active',
    title: text(
      'PR に反映しました。自動の確認を待っています',
      'Published to the PR. Waiting for the automated review',
    ),
    body: text(
      '今の版のレビューは、まだ始まっていません。結果が届くまで、マージは待ってください。',
      'The review of the current version has not started yet. Do not merge before the result arrives.',
    ),
  },
  pull_unreviewed: {
    label: text('レビュー結果なし', 'No review result'),
    tone: 'hold',
    title: text(
      '今の版のレビュー結果はまだありません',
      'There is no review result for the current version yet',
    ),
    body: text(
      '問題がないとは扱いません。レビューが始まらないときは、差分、投稿、CI を GitHub で直接確かめてください。',
      'This does not mean there are no problems. If the review does not start, check the changes, comments, and CI directly on GitHub.',
    ),
  },
  pull_unconfirmed: {
    label: text('PR の状態が未確認', 'PR status not confirmed'),
    tone: 'hold',
    title: text('PR の今の状態を確認できていません', 'The current status of the PR could not be confirmed'),
    body: text(
      'GitHub で今の状態を確かめるまで、マージは待ってください。',
      'Do not merge before you check the current status on GitHub.',
    ),
  },
  pull_fix: {
    label: text('修正候補・未反映', 'Proposed fix · not applied'),
    tone: 'attention',
    title: text('修正候補はまだ PR に入っていません', 'A proposed fix is not in the PR yet'),
    body: text(
      '先にマージすると、候補が入らないままこの依頼は完了します。',
      'If you merge the PR first, this task will be completed without the proposed fix.',
    ),
  },
  pull_attention: {
    label: text('レビューの確認待ち', 'Review needs attention'),
    tone: 'attention',
    title: text(
      'PR のレビューが、人の確認を求めています',
      'The automated PR review needs a person to check it',
    ),
    body: text(
      '下の「PR の確認状況」で保留の理由を確かめ、直すかを決めてください。決めるまで、マージは待ってください。',
      'Check why it is on hold under “PR review and CI status” below, then decide whether to make changes. Do not merge before you decide.',
    ),
  },
  review_incomplete: {
    label: text('レビュー未完了', 'Review incomplete'),
    tone: 'hold',
    title: text('PR のレビューを終えられていません', 'The automated PR review could not be completed'),
    body: text(
      '問題がないとは扱いません。差分、投稿、CI を GitHub で直接確かめてください。',
      'This does not mean there are no problems. Check the changes, comments, and CI directly on GitHub.',
    ),
  },
  pull_undrafted: {
    label: text('下書きを解除済み', 'No longer a draft'),
    tone: 'hold',
    title: text('下書きが解除されています', 'The PR is no longer a draft'),
    body: text(
      '自動のレビューと修正は行いません。マージするかは、差分、投稿、CI を GitHub で確かめて決めてください。',
      'Automated review and fixes will not run. Check the changes, comments, and CI on GitHub before deciding whether to merge.',
    ),
  },
  posts_unconfirmed: {
    label: text('PR の投稿を確認', 'Check PR comments'),
    tone: 'hold',
    title: text('PR の投稿に、確認できていないものがあります', 'Some comments on the PR have not been checked'),
    body: text(
      'レビューの後に届いたか、取り込みや投稿者の権限を確認できていない投稿があります。GitHub で読むまで、マージは待ってください。',
      'Some comments arrived after the review, could not be fully fetched, or are from authors whose permissions could not be confirmed. Do not merge before you read them on GitHub.',
    ),
  },
  ci_failed: {
    label: text('CI が失敗', 'CI failed'),
    tone: 'attention',
    title: text('PR の CI が失敗しています', 'CI has failed on the PR'),
    body: text(
      '失敗した検査を GitHub で確かめてください。原因が分かるまで、マージは待ってください。',
      'Look at the failed checks on GitHub. Do not merge before you know the cause.',
    ),
  },
  ci_pending: {
    label: text('CI の結果待ち', 'Waiting for CI'),
    tone: 'active',
    title: text('CI の結果を待っています', 'Waiting for the CI result'),
    body: text(
      'レビューに要対応の指摘はありません。CI が終わるまで、マージは待ってください。',
      'The automated review has no findings that need action. Do not merge before CI finishes.',
    ),
  },
  ci_unknown: {
    label: text('CI を確認できず', 'CI not confirmed'),
    tone: 'hold',
    title: text('CI の結果を確認できていません', 'The CI result could not be confirmed'),
    body: text(
      'レビューに要対応の指摘はありませんが、CI に成功したとは扱いません。GitHub で結果を確かめてください。',
      'The automated review has no findings that need action, but CI is not treated as passed. Check the result on GitHub.',
    ),
  },
  ci_none: {
    label: text('CI の報告なし', 'No CI report'),
    tone: 'hold',
    title: text('この版への CI の報告はありません', 'No CI has been reported for this version'),
    body: text(
      'レビューに要対応の指摘はありませんが、検査に合格したとは扱いません。CI を使わないリポジトリなら、必要な検査と差分を人が確かめて判断してください。',
      'The automated review has no findings that need action, but this is not treated as passing CI. If the repository does not use CI, a person needs to confirm the necessary checks and the changes before deciding.',
    ),
  },
  unknown: {
    label: text('PR の状態を確認', 'Check PR status'),
    tone: 'attention',
    title: text('PR の状態を確認してください', 'Check the status of the PR'),
    body: text(
      'マージを判断できる状態かを、この画面では判別できません。レビューの結果と、GitHub の差分、投稿、CI を確かめてください。',
      'This screen cannot tell whether the PR is ready for a merge decision. Check the review result, and the changes, comments, and CI on GitHub.',
    ),
  },
};

const isOpenCode = (code: string): code is OpenCode => Object.hasOwn(OPEN_PULLS, code);

/** レビューの判定に入っていない投稿。本文のない Approve などの empty と、扱い済みの seen は含めない。 */
const UNJUDGED: ReadonlySet<PostReason> = new Set<PostReason>([
  'asked',
  'crowded',
  'edited',
  'late',
  'unreviewed',
]);

export const hasUnjudged = (posts: Detail['pull_posts']): boolean =>
  posts?.pending.some(({ reason }) => UNJUDGED.has(reason)) ?? false;

type OpenDetail = Pick<Detail, 'pull_posts' | 'standing' | 'task'>;

function openCode({ pull_posts: posts, standing, task }: OpenDetail): OpenCode {
  // この 2 つは、どの版のサーバーの記録でも分かり、マージの前に必ず伝える。
  if (lacksRepair(task)) return 'pull_fix';
  if (watchFailed(task)) return 'pull_unconfirmed';
  if (!standing) {
    // 前の版のサーバー。レビュー済みの記録があっても、マージに進めるとは推測しない。
    if (draftLifted(task)) return 'pull_undrafted';
    return pullTurn(task) === 'review' ? 'pull_unreviewed' : 'unknown';
  }
  const { code } = standing;
  if (code === 'pull_ready' && hasUnjudged(posts)) return 'posts_unconfirmed';
  // 指摘なしで終えたレビューに、保留の理由はない。人の確認が要るのは、その後の投稿になる。
  const { pr_head: head, pr_review: review } = task;
  if (code === 'pull_attention' && review?.head === head && review?.phase === 'clear')
    return 'posts_unconfirmed';
  return isOpenCode(code) ? code : 'unknown';
}

/** 開いていない PR と、ほかの方式の依頼では null。文は、呼んだ時の言語になる。 */
export function openPull(detail: OpenDetail): OpenPull | null {
  if (pullPhase(detail.task) !== 'open') return null;
  const code = openCode(detail);
  if (
    detail.task.member &&
    (code === 'pull_ready' ||
      (detail.standing?.code === 'pull_attention' &&
        code === 'posts_unconfirmed' &&
        !hasUnjudged(detail.pull_posts)))
  ) {
    return {
      code: 'pull_attention',
      tone: 'active',
      label: read(text('親依頼で確認', 'Check parent task')),
      title: read(text('この PR は複数の変更の一つです', 'This PR is part of a set of changes')),
      body: read(
        text(
          'GitHub の投稿と CI を確認し、親依頼で必須の組み合わせ検証と適用順を確認するまで、マージを待ってください。',
          'Check comments and CI on GitHub. Wait to merge until you have checked the required combined tests and rollout order in the parent task.',
        ),
      ),
    };
  }
  const { body, label, revised, title, tone } = OPEN_PULLS[code];
  // 自動で直し始める間は、人の対応が要るように目立たせない。
  const starts = code === 'pull_fix' && detail.standing?.group === 'active';
  return {
    code,
    label: read(label),
    tone: starts ? 'active' : tone,
    title: read(title),
    body: read(body),
    ...(revised && { revised: { body: read(revised.body), more: read(revised.more) } }),
  };
}
