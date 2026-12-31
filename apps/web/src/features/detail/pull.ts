// 発行した PR について、GitHub から取り込んだものと、その版のレビューの表示。
// どちらも承認ではない。発行した版の記録だけを今の状況とし、ほかの版の記録と分ける。
// 投稿をレビューに渡したかと、その理由は、サーバーが CLI と共通の規則で選ぶ。画面では選び直さない。

import { availableActions, isHeld } from '@/features/actions/available';
import { ACTION_LABELS } from '@/features/actions/labels';
import { lookup } from '@/lib/lookup';
import { approvesOnPull, draftLifted, pullPhase, reviewsPull, watchFailed } from '@/lib/publication';
import type { Lens, PostReason } from '@/lib/types';
import { ADVICE, CI_STATES, LENSES, nameOf, POST_KINDS, PULL_REVIEWS, VERDICT_TONES, VERDICTS } from './labels';
import {
  type Fact,
  githubLink,
  list,
  managed,
  type ReportGroup,
  reportGroups,
  running,
  short,
  stamp,
  type Status,
} from './model';
import { openPull } from './open-pull';
import type {
  DetailView,
  FindingView,
  JudgmentView,
  List,
  OtherPostView,
  PostView,
  PullFeedView,
  PullReviewView,
  ReceivedPostView,
  TaskView,
} from './types';

/** 1 つの一覧に並べる投稿の数。残りは件数を示し、GitHub で読んでもらう。 */
export const MAX_POSTS = 20;
const EXCERPT = 80;

export interface ProofLine extends Status {
  name: string;
  text: string;
}

export interface PostRow extends Status {
  id: string;
  /** 投稿者と種類。 */
  title: string;
  /** 投稿の原文。空なら note に理由がある。 */
  body: string;
  excerpt: string;
  /** 原文についての画面の説明。投稿者の文と混ぜない。 */
  note: string;
  reason: string;
  facts: readonly Fact[];
  link: string | null;
}

export interface AdviceRow extends Status {
  lens: string;
  name: string;
  summary: string;
  findings: List<FindingView>;
}

export interface ReviewSummary extends Status {
  head: string;
  /** この段階の意味。AI の文ではない。今の状況でなければ空で、理由は欄の先頭にまとめる。 */
  note: string;
  /** レビューを始めた後に CI の結果が変わったときの説明。変わっていなければ空。 */
  ciChange: string;
  /** 折りたたみの外で示す要点。役目を終えたものは空にし、全文を facts に入れる。 */
  summary: string;
  facts: readonly Fact[];
  groups: readonly ReportGroup[];
  advice: readonly AdviceRow[];
  verdict: ProofLine | null;
  judgment?: JudgmentView;
  repair: string;
  posts: readonly PostRow[];
}

export interface PullActivity {
  /** 発行した版の記録が、今の状況ではないことの説明。行ごとには繰り返さない。 */
  record: string;
  github: readonly ProofLine[];
  /** 発行した版のレビュー。まだなければ null。 */
  review: ReviewSummary | null;
  /** ほかの版のレビュー。今の版の結果として示さない。 */
  past: ReviewSummary | null;
  /** 書き込める人の投稿のうち、今の版の判定に含まれないもの。 */
  pending: readonly PostRow[];
  /** 今はレビューの対象にならない投稿。以前のレビューで参照したものも含む。 */
  excluded: readonly PostRow[];
  /** 投稿があるのに、前の版のサーバーが扱いを返していない。投稿がないようには見せない。 */
  unsorted: boolean;
  next: readonly string[];
}

// 制御文字と、文字の並び順を変える文字。表示を隠したり、別の文に見せたりできる。
const UNSAFE = /[^\P{Cc}\n\t]|\p{Bidi_Control}/gu;

export const visibleText = (text: string): string => text.replace(/\r\n?/g, '\n').replace(UNSAFE, '\ufffd');

/** 投稿と、それを読んだ AI の文を、表示の前にまとめて置き換える。 */
export function visible<T>(value: T | undefined): T | undefined {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
    typeof item === 'string' ? visibleText(item) : item,
  );
}

/** この依頼の PR にある投稿だけをリンクにする。ほかの PR や、似た別の場所には導かない。 */
export function postLink(url: string, pull: string | undefined): string | null {
  const base = githubLink(pull);
  if (!base || !url.toLowerCase().startsWith(`${base.toLowerCase()}#`)) return null;
  const place = url.slice(base.length + 1);
  return /^(?:issuecomment-|pullrequestreview-|discussion_r)[0-9]+$/.test(place) ? `${base}#${place}` : null;
}

/** 人がマージするか決められる間か。閉じた後や更新中の案内は、上の PR の欄が行う。 */
const isOpen = (t: TaskView): boolean => reviewsPull(t) || pullPhase(t) === 'open';

const isPublished = (t: TaskView, head: string): boolean => t.pr_head !== undefined && head === t.pr_head;

/** 発行した版の記録を、今の状況として示せない理由。示せるときは空。 */
function staleNote(t: TaskView): string {
  if (!isOpen(t)) return 'PR の今の状態は、上の表示で確認してください。';
  return watchFailed(t) ? 'その後の自動確認に失敗しています。今の状態は GitHub で確認してください。' : '';
}

const isLive = (t: TaskView, head: string): boolean => isPublished(t, head) && staleNote(t) === '';

/** 今の成功や、人への求めに見せない書き方。 */
const former = (label: string): string => `当時は「${label}」`;

export function pullActivity(view: DetailView): PullActivity | null {
  const { pull_posts: posts, task: t } = view;
  if (!approvesOnPull(t) || (!t.pr_feed && !t.pr_review)) return null;
  const feed = visible(t.pr_feed);
  const review = visible(t.pr_review);
  const current = review && isPublished(t, review.head) ? review : undefined;
  const summary = review ? reviewSummary(t, review, posts?.received) : null;
  const rows = (entries: List<OtherPostView>) =>
    matched(entries, feed?.comments).map(([post, { reason }]) =>
      postRow(t, post, lookup(OTHERS, reason) ?? UNKNOWN),
    );
  const stale = [feed, review].some((record) => record && isPublished(t, record.head)) ? staleNote(t) : '';
  return {
    record: stale && `最後に確認できたときの記録です。${stale}`,
    github: githubLines(t, feed),
    review: current ? summary : null,
    past: current ? null : summary,
    pending: rows(posts?.pending),
    excluded: rows(posts?.excluded),
    unsorted: !posts && [feed, review].some((record) => list(record?.comments).length > 0),
    next: nextSteps(view, current),
  };
}

/** 扱いの記録を、その投稿と組にする。順はサーバーが決めた新しい順のまま。 */
function matched<T extends { id: string }>(entries: List<T>, posts: List<PostView>): [PostView, T][] {
  return list(entries).flatMap((entry): [PostView, T][] => {
    const post = list(posts).find(({ id }) => id === entry.id);
    return post ? [[post, entry]] : [];
  });
}

const CI_NOTES: Readonly<Record<PullFeedView['ci'], string>> = {
  none: 'この版への報告はありません。合格とは扱いません。',
  pending: '結果はまだ決まっていません。',
  success: '承認とは別です。',
  failure: 'GitHub で失敗した検査を確認してください。',
  unknown: '結果を取得できていません。成功とは扱いません。',
};

function githubLines(t: TaskView, feed: PullFeedView | undefined): ProofLine[] {
  if (!feed)
    return [
      {
        name: 'GitHub の取り込み',
        tone: 'idle',
        label: '記録なし',
        text: 'PR の投稿と CI は、GitHub で確認してください。',
      },
    ];
  const same = isPublished(t, feed.head);
  const live = isLive(t, feed.head);
  const ci = lookup(CI_STATES, feed.ci) ?? CI_STATES.unknown;
  const count = list(feed.comments).length;
  const draft = feed.draft
    ? '発行した版と同じ先端で、下書きのままです。'
    : '発行した版と同じ先端です。下書きが解除されているため、自動のレビューと修正は行いません。';
  // 修正が止まっている間は、前に発行した版のマージだけが取り込まれる。
  const previous = feed.status === 'merged' ? 'マージ済みの、前に発行した版' : '前に発行した版';
  const origin = feed.head === t.pr_previous ? previous : '発行した版と違う先端';
  const old = `${origin}の記録です。今の版の状況ではありません。`;
  const result = live ? (lookup(CI_NOTES, feed.ci) ?? CI_NOTES.unknown) : '';
  return [
    {
      name: '取り込んだ版',
      // マージを確かめた版は、止まっているようにも、対応が要るようにも見せない。
      tone: live ? 'active' : same && pullPhase(t) === 'merged' ? 'idle' : 'hold',
      label: short(feed.head),
      text: live ? draft : same ? '発行した版の記録です。' : old,
    },
    {
      name: 'GitHub の CI',
      // ほかの版や、確かめ直せていないときの成功を、今の成功に見せない。
      tone: live ? ci.tone : 'idle',
      label: same && !live ? former(ci.label) : ci.label,
      text: same ? result : '今の版の結果ではありません。',
    },
    {
      name: 'GitHub の投稿',
      tone: feed.partial ? 'hold' : 'idle',
      label: feed.partial ? `${count} 件・一部のみ` : `${count} 件`,
      text: feed.partial
        ? '取り込めていない投稿か、権限を確認できていない投稿者があります。ここにないことは、指摘がないことを示しません。'
        : '取り込んだだけでは、承認にも修正の指示にもなりません。',
    },
  ];
}

const REVIEW_NOTES: Readonly<Record<PullReviewView['phase'], string>> = {
  observing: '観点ごとに順に確認しています。採否はまだ決まっていません。',
  deciding: '報告、投稿、CI を照合しています。採否はまだ決まっていません。',
  clear: 'レビューの結果で、承認ではありません。',
  attention: '自動では決めずに止めています。',
  fix: '修正候補はまだ差分にも PR にも反映していません。',
  incomplete: '問題がないとは扱いません。',
  applied: '修正を始めた記録です。解消したかは、更新した版で確かめます。',
};

const ciLabel = (ci: PullFeedView['ci']): string => (lookup(CI_STATES, ci) ?? CI_STATES.unknown).label;

/** 同じ先端でも、CI はレビューを始めた後に変わる。保存した要点は書き換えず、二つの時点を並べる。 */
function ciChange({ pr_feed: feed }: TaskView, { ci, head, summary }: PullReviewView): string {
  if (!summary || !feed || feed.head !== head) return '';
  const start = ciLabel(ci);
  const last = ciLabel(feed.ci);
  if (start === last) return '';
  return `CI はレビュー開始時「${start}」、最後の取り込みで「${last}」でした。`;
}

const inProgress = ({ phase }: PullReviewView): boolean => phase === 'observing' || phase === 'deciding';
const isActive = (t: TaskView, review: PullReviewView): boolean =>
  inProgress(review) && reviewsPull(t) && running(t);

/** 段階そのものの名前。途中で止まったものと、この画面が知らない段階を、問題なしに見せない。 */
function phaseStatus(t: TaskView, review: PullReviewView): Status & { note: string } {
  if (inProgress(review) && !isActive(t, review))
    return { label: '途中で停止', tone: 'hold', note: '採否は決まっていません。問題がないとは扱いません。' };
  const status = lookup(PULL_REVIEWS, review.phase);
  const note = lookup(REVIEW_NOTES, review.phase);
  if (!status || !note)
    return {
      label: '結果を判別できず',
      tone: 'hold',
      note: 'この画面では判別できない結果です。問題がないとは扱いません。',
    };
  return { ...status, note };
}

/** 前の版、終わった PR、確かめ直せていない PR の結果を、今の成功や警告として目立たせない。 */
function reviewStatus(t: TaskView, review: PullReviewView): Status & { note: string } {
  const status = phaseStatus(t, review);
  if (isLive(t, review.head)) return status;
  if (!isPublished(t, review.head)) return { ...status, tone: 'idle' };
  return {
    label: former(status.label),
    tone: isOpen(t) ? 'hold' : 'idle',
    note: '',
  };
}

/** 渡した指示と、これから渡せる指示だけを示す。見送った案や、終わった PR への案は渡らない。 */
const handsOver = (t: TaskView, { head, phase }: PullReviewView): boolean =>
  phase === 'applied' || (phase === 'fix' && isPublished(t, head) && isOpen(t));

function reviewSummary(t: TaskView, review: PullReviewView, received: List<ReceivedPostView>): ReviewSummary {
  const { judgment } = review;
  const missing = isActive(t, review) ? '確認を待っています' : 'この観点の報告はありません';
  const verdict = judgment?.verdict;
  // 総合判断が修正を求めたときの要約には入らないので、判定によらずに数える。
  const demands = list(review.comments).filter((post) => post.request_changes).length;
  const change = ciChange(t, review);
  // マージ前は、対応が要る理由を折りたたまない。指摘がなく、CI の説明が古くなった要点だけを内訳に移す。
  const settled =
    isPublished(t, review.head) && (pullPhase(t) === 'merged' || (review.phase === 'clear' && change !== ''));
  return {
    ...reviewStatus(t, review),
    head: short(review.head),
    ciChange: change && !settled ? `${change}次の要点は、書いた時点の記録です。` : change,
    summary: settled ? '' : review.summary,
    facts: [
      ['レビューした版', `${short(review.head)}（この版で ${review.round} 回目）`],
      ['開始時の CI', ciLabel(review.ci)],
      ...(settled && review.summary ? [['書いた時点の要点', review.summary] as const] : []),
      ...(demands > 0 ? [['変更の要求', `${demands} 件`] as const] : []),
    ],
    groups: managed(t)
      ? reportGroups(review.reports, judgment, false).map((group) =>
          group.received ? group : { ...group, summary: missing },
        )
      : [],
    advice: managed(t) ? [] : adviceRows(review, missing),
    verdict: verdict
      ? {
          name: '総合判断',
          tone: isLive(t, review.head) ? (lookup(VERDICT_TONES, verdict) ?? 'idle') : 'idle',
          label: nameOf(VERDICTS, verdict, '未判定'),
          text: judgment?.action ?? '',
        }
      : null,
    judgment,
    repair: handsOver(t, review) ? (review.repair ?? '') : '',
    posts: matched(received, review.comments).map(([post, entry]) =>
      postRow(t, post, receivedTreatment(t, review, entry)),
    ),
  };
}

/** 総合判断の担当がいないときの意見。だれも採否を決めていないので、どれも助言として示す。 */
function adviceRows({ opinions }: PullReviewView, missing: string): AdviceRow[] {
  return Object.entries(LENSES).map(([lens, name]) => {
    const opinion = opinions?.[lens as Lens]?.opinion;
    const verdict = opinion?.verdict ?? 'pending';
    return {
      lens,
      name,
      // 指摘がなくても、合格の印は付けない。
      tone: verdict === 'pass' ? 'active' : (lookup(VERDICT_TONES, verdict) ?? 'idle'),
      label: opinion ? nameOf(ADVICE, verdict, '未判定') : '未着',
      summary: opinion?.summary ?? missing,
      findings: opinion?.findings,
    };
  });
}

interface Treatment extends Status {
  reason: string;
}

/** 今の版のレビューに渡していない投稿の扱い。 */
const OTHERS: Readonly<Record<PostReason, Treatment>> = {
  asked: {
    tone: 'hold',
    label: '人に確認を依頼',
    reason: '今の版への投稿だと確認できない変更の要求です。レビューには渡さず、人に確認を求めました。',
  },
  seen: {
    tone: 'hold',
    label: '以前の確認で参照',
    reason: '以前のレビューか、人への確認で扱いました。今の版で解消したかの記録はありません。',
  },
  edited: {
    tone: 'hold',
    label: '編集後・未判定',
    reason: 'レビューの後に編集されています。編集後の内容は、今回の判定に含まれません。',
  },
  late: {
    tone: 'hold',
    label: 'レビュー開始後に追加',
    reason: 'レビューを始めた後に届いたか、投稿者を確認できた投稿です。今回の判定に含まれません。',
  },
  crowded: {
    tone: 'hold',
    label: '今回の判定の対象外',
    reason: '一度に確認できる件数の上限で入らなかったか、レビューを始めた後に加わりました。',
  },
  unreviewed: {
    tone: 'hold',
    label: '取り込みのみ',
    reason: '今の版のレビューでは、まだ判定していません。',
  },
  empty: {
    tone: 'hold',
    label: '本文なし',
    reason: '読める本文がないため、レビューに渡していません。GitHub で確認してください。',
  },
  elsewhere: {
    tone: 'idle',
    label: '別の版への投稿',
    reason: '今の版への指摘とは扱いません。まだ当てはまるなら、今の版に投稿し直してください。',
  },
  outdated: {
    tone: 'idle',
    label: '変更済みの箇所',
    reason: '投稿の後に箇所が変わったか、対象の版を確認できないため、今の版への指摘とは扱いません。',
  },
  refused: {
    tone: 'idle',
    label: '権限なし',
    reason: 'このリポジトリに書き込める人の投稿ではないため、レビューに渡していません。',
  },
  failed: {
    tone: 'hold',
    label: '権限を未確認',
    reason: '投稿者の権限を GitHub に照会できなかったため、レビューに渡していません。',
  },
  unasked: {
    tone: 'hold',
    label: '権限を未確認',
    reason: 'このリポジトリに書き込める人の投稿だと確認していないため、レビューに渡していません。',
  },
};
const UNKNOWN: Treatment = {
  tone: 'hold',
  label: '扱いを判別できず',
  reason: 'この画面では判別できない扱いです。GitHub で確認してください。',
};

/** レビューに渡した投稿の扱い。投稿ごとの採否は記録されないので、全体の結果から推測しない。 */
function receivedTreatment(t: TaskView, review: PullReviewView, { cut, since }: ReceivedPostView): Treatment {
  const reasons = [
    `投稿ごとの採否は記録していません。レビュー全体の結果は「${phaseStatus(t, review).label}」です。`,
    cut ? '長いため、全文はレビューに渡せていません。' : '',
    since === 'gone' ? '最新の取り込みにはありません。' : '',
    since === 'edited' ? 'この後に編集されています。' : '',
  ];
  return {
    tone: isLive(t, review.head) ? 'active' : 'idle',
    label: 'レビューで参照',
    reason: reasons.join(''),
  };
}

function postRow(t: TaskView, post: PostView, treatment: Treatment): PostRow {
  const { author, body, head, kind, outdated, path, permission, truncated, trusted, updated_at: at } = post;
  const time = Date.parse(at);
  const line = body.trim().replace(/\s+/g, ' ');
  const place = path ? `${path}${post.line === undefined ? '' : `:${post.line}`}` : '';
  const version = head
    ? `${short(head)}（${isPublished(t, head) ? '発行した版' : '発行した版とは別'}）`
    : '記録なし';
  const { label, reason, tone } = treatment;
  return {
    id: post.id,
    label,
    tone,
    reason,
    title: `${author} · ${nameOf(POST_KINDS, kind, '投稿')}${post.request_changes ? '（変更の要求）' : ''}`,
    body,
    excerpt: [...line].length > EXCERPT ? `${[...line].slice(0, EXCERPT).join('')}…` : line,
    note: truncated
      ? body
        ? '長い投稿のため、先頭だけを取り込んでいます。'
        : '長い投稿のため、本文を取り込んでいません。'
      : line
        ? ''
        : '本文はありません。',
    facts: [
      [
        '投稿者の権限',
        trusted ? '書き込める人と確認済み' : permission === 'refused' ? '書き込み権限なし' : '未確認',
      ],
      ['場所', place ? `${place}${outdated ? '（変更済みか、対象の版が不明）' : ''}` : 'PR 全体'],
      ['対象の版', version],
      ['投稿・編集', Number.isNaN(time) ? '記録なし' : stamp(time)],
    ],
    link: postLink(post.url, t.published_url),
  };
}

/** レビューがまだ判定していない投稿の件数。前に扱ったものを、新しい投稿のように数えない。 */
function leftNote(pending: List<OtherPostView>): string {
  const left = list(pending).filter(({ reason }) => reason !== 'seen').length;
  return left > 0 ? `レビューで判定していない投稿が ${left} 件あります。` : '';
}

/** 今の状況の説明は、上の PR の案内が行う。ここでは同じ文を繰り返さず、続け方だけを示す。 */
function nextSteps(view: DetailView, review: PullReviewView | undefined): string[] {
  const { task: t } = view;
  if (!isOpen(t)) return [];
  const offered = availableActions(view, false);
  const cleanup = offered.includes('cleanup')
    ? `「${ACTION_LABELS.cleanup}」を選び、残った実行環境を片付けてください。`
    : '';
  const left = leftNote(view.pull_posts?.pending);
  const steps = (...texts: string[]) => [...texts, left].filter(Boolean);
  // 使えない版では、レビューのどの結果からも、マージや自動の修正に進まない。
  if (isHeld(view))
    return steps(
      'レビューの結果にかかわらず、この PR はマージしないでください。修正候補があっても、自動では直しません。',
      '上の案内を読み、この依頼を続けるか、この版をやめるかを決めてください。',
      cleanup,
    );
  if (reviewsPull(t)) {
    if (running(t)) return [];
    return [cleanup || 'GitHub で差分と CI を直接確認してください。'];
  }
  const lifted = draftLifted(t);
  // 下書きを解除した PR への修正の依頼は、サーバーが受け付けない。
  const revise = !offered.includes('revise')
    ? ''
    : lifted
      ? '直すときは、先に GitHub で PR を下書きに戻してください。'
      : `直すときは「${ACTION_LABELS.revise}」で、直す内容を伝えます。`;
  if (!review) {
    const waiting = lifted ? '自動のレビューは行いません。' : '今の版のレビュー結果はまだありません。';
    return steps(`${waiting}GitHub で差分と CI を確認できます。`);
  }
  const code = openPull(view)?.code;
  switch (review.phase) {
    case 'clear':
      // 指摘がなくても、CI、投稿、PR の状態のどれかが未確認なら、マージに進めるとは書かない。
      return steps(
        code === 'pull_ready' ? 'GitHub で差分と CI を確かめ、問題がなければ人が PR をマージします。' : '',
      );
    case 'attention':
      return code === 'pull_attention'
        ? steps(revise, '直さない場合は、GitHub で差分と CI を確かめてからマージを判断します。')
        : steps('レビュー結果の保留の理由を確かめてください。', revise);
    case 'fix':
      return steps(
        lifted
          ? '下書きが解除されているため、自動では修正しません。'
          : 'PR が今の版の下書きのままで、投稿と CI をすべて確認でき、自動修正の上限内なら、自動で修正を始めます。',
        lifted
          ? revise
          : revise && `始まらないときや、別の直し方にするときは「${ACTION_LABELS.revise}」を選びます。`,
      );
    case 'applied':
      return steps('GitHub で今の版の差分を確かめてください。', revise);
    default:
      return steps(
        code === 'review_incomplete'
          ? ''
          : 'レビューの結果に頼らず、GitHub で差分と CI を直接確認してください。',
        revise,
      );
  }
}
