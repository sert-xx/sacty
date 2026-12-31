// 開いている PR の、今の版について言えること。題名、PR の案内、操作の欄が同じ言葉を使う。
// 状況の判定はサーバーの standing に任せ、ここでは安全な側に倒すことだけを足す。
// 操作の可否は表さない。引き継ぎの停止と参照元の警告は、使う側が先に確かめる。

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

interface OpenText {
  /** 題名の横に出す短い名前。 */
  label: string;
  tone: Tone;
  /** 案内の見出し。操作の欄にも同じ文を出す。 */
  title: string;
  body: string;
  /** 指摘への返答を先に示す版で、body の代わりに開いて示す文と、続け方に移す文。 */
  revised?: { body: string; more: string };
}

export interface OpenPull extends OpenText {
  code: OpenCode;
}

const MERGE =
  '問題がなければ、GitHub で下書きを解除し、PR をマージすると完了です。Approve だけでは完了になりません。';
const BY_HAND = '自動ではマージしません。';

/** マージに進めると書くのは pull_ready だけ。ほかは、先に確かめることか、待つ理由を書く。 */
const OPEN_PULLS: Readonly<Record<OpenCode, OpenText>> = {
  pull_ready: {
    label: 'GitHub で判断',
    tone: 'active',
    title: 'GitHub の PR で差分を確認してください',
    body: `レビューに要対応の指摘はなく、CI は成功しています。どちらも承認ではありません。${MERGE}${BY_HAND}`,
    // レビューと CI の結果は「PR の確認状況」で読める。
    revised: { body: MERGE, more: BY_HAND },
  },
  pull_created: {
    label: '自動の確認待ち',
    tone: 'active',
    title: 'PR に反映しました。自動の確認を待っています',
    body: '今の版のレビューは、まだ始まっていません。結果が届くまで、マージは待ってください。',
  },
  pull_unreviewed: {
    label: 'レビュー結果なし',
    tone: 'hold',
    title: '今の版のレビュー結果はまだありません',
    body: '問題がないとは扱いません。レビューが始まらないときは、差分、投稿、CI を GitHub で直接確かめてください。',
  },
  pull_unconfirmed: {
    label: 'PR の状態が未確認',
    tone: 'hold',
    title: 'PR の今の状態を確認できていません',
    body: 'GitHub で今の状態を確かめるまで、マージは待ってください。',
  },
  pull_fix: {
    label: '修正候補・未反映',
    tone: 'attention',
    title: '修正候補はまだ PR に入っていません',
    body: '先にマージすると、候補が入らないままこの依頼は完了します。',
  },
  pull_attention: {
    label: 'レビューの確認待ち',
    tone: 'attention',
    title: 'PR のレビューが、人の確認を求めています',
    body: '下の「PR の確認状況」で保留の理由を確かめ、直すかを決めてください。決めるまで、マージは待ってください。',
  },
  review_incomplete: {
    label: 'レビュー未完了',
    tone: 'hold',
    title: 'PR のレビューを終えられていません',
    body: '問題がないとは扱いません。差分、投稿、CI を GitHub で直接確かめてください。',
  },
  pull_undrafted: {
    label: '下書きを解除済み',
    tone: 'hold',
    title: '下書きが解除されています',
    body: '自動のレビューと修正は行いません。マージするかは、差分、投稿、CI を GitHub で確かめて決めてください。',
  },
  posts_unconfirmed: {
    label: 'PR の投稿を確認',
    tone: 'hold',
    title: 'PR の投稿に、確認できていないものがあります',
    body: 'レビューの後に届いたか、取り込みや投稿者の権限を確認できていない投稿があります。GitHub で読むまで、マージは待ってください。',
  },
  ci_failed: {
    label: 'CI が失敗',
    tone: 'attention',
    title: 'PR の CI が失敗しています',
    body: '失敗した検査を GitHub で確かめてください。原因が分かるまで、マージは待ってください。',
  },
  ci_pending: {
    label: 'CI の結果待ち',
    tone: 'active',
    title: 'CI の結果を待っています',
    body: 'レビューに要対応の指摘はありません。CI が終わるまで、マージは待ってください。',
  },
  ci_unknown: {
    label: 'CI を確認できず',
    tone: 'hold',
    title: 'CI の結果を確認できていません',
    body: 'レビューに要対応の指摘はありませんが、CI に成功したとは扱いません。GitHub で結果を確かめてください。',
  },
  ci_none: {
    label: 'CI の報告なし',
    tone: 'hold',
    title: 'この版への CI の報告はありません',
    body: 'レビューに要対応の指摘はありませんが、検査に合格したとは扱いません。CI を使わないリポジトリなら、必要な検査と差分を人が確かめて判断してください。',
  },
  unknown: {
    label: 'PR の状態を確認',
    tone: 'attention',
    title: 'PR の状態を確認してください',
    body: 'マージを判断できる状態かを、この画面では判別できません。レビューの結果と、GitHub の差分、投稿、CI を確かめてください。',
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

/** 開いていない PR と、ほかの方式の依頼では null。 */
export function openPull(detail: OpenDetail): OpenPull | null {
  if (pullPhase(detail.task) !== 'open') return null;
  const code = openCode(detail);
  const text = OPEN_PULLS[code];
  // 自動で直し始める間は、人の対応が要るように目立たせない。
  const starts = code === 'pull_fix' && detail.standing?.group === 'active';
  return { ...text, code, tone: starts ? 'active' : text.tone };
}
