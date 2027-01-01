// 発行した PR について、GitHub から取り込んだものと、その版のレビューの表示。
// どちらも承認ではない。発行した版の記録だけを今の状況とし、ほかの版の記録と分ける。
// 投稿をレビューに渡したかと、その理由は、サーバーが CLI と共通の規則で選ぶ。画面では選び直さない。

import { availableActions, isHeld } from '@/features/actions/available';
import { ACTION_LABELS, amount, sentences } from '@/features/actions/labels';
import { read, say, type Text, text } from '@/lib/locale';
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
  if (!isOpen(t))
    return say(
      'PR の今の状態は、上の表示で確認してください。',
      'See the notice above for the current status of the PR.',
    );
  return watchFailed(t)
    ? say(
        'その後の自動確認に失敗しています。今の状態は GitHub で確認してください。',
        'Automatic checks have failed since then. Check the current status on GitHub.',
      )
    : '';
}

const isLive = (t: TaskView, head: string): boolean => isPublished(t, head) && staleNote(t) === '';

/** 今の成功や、人への求めに見せない書き方。 */
const former = (label: string): string => say(`当時は「${label}」`, `“${label}” at that time`);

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
    record:
      stale &&
      sentences(
        say('最後に確認できたときの記録です。', 'This is the record from the last successful check.'),
        stale,
      ),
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

const CI_NOTES: Readonly<Record<PullFeedView['ci'], Text>> = {
  none: text(
    'この版への報告はありません。合格とは扱いません。',
    'Nothing has been reported for this version. This is not treated as a pass.',
  ),
  pending: text('結果はまだ決まっていません。', 'The result is not final yet.'),
  success: text('承認とは別です。', 'This is separate from approval.'),
  failure: text('GitHub で失敗した検査を確認してください。', 'Look at the failed checks on GitHub.'),
  unknown: text(
    '結果を取得できていません。成功とは扱いません。',
    'The result could not be fetched. It is not treated as a pass.',
  ),
};

/** 今の版ではない取り込みの説明。どの版のものかを添える。 */
function otherHeadNote(t: TaskView, feed: PullFeedView): string {
  const stale = say('今の版の状況ではありません。', 'It does not show the status of the current version.');
  if (feed.head !== t.pr_previous)
    return sentences(
      say(
        '発行した版と違う先端の記録です。',
        'This is the record for a head that differs from the issued version.',
      ),
      stale,
    );
  // 修正が止まっている間は、前に発行した版のマージだけが取り込まれる。
  return sentences(
    feed.status === 'merged'
      ? say(
          'マージ済みの、前に発行した版の記録です。',
          'This is the record for the previously issued version, which has been merged.',
        )
      : say('前に発行した版の記録です。', 'This is the record for the previously issued version.'),
    stale,
  );
}

function githubLines(t: TaskView, feed: PullFeedView | undefined): ProofLine[] {
  if (!feed)
    return [
      {
        name: say('GitHub の取り込み', 'Data from GitHub'),
        tone: 'idle',
        label: say('記録なし', 'No record'),
        text: say('PR の投稿と CI は、GitHub で確認してください。', 'Check the PR comments and CI on GitHub.'),
      },
    ];
  const same = isPublished(t, feed.head);
  const live = isLive(t, feed.head);
  const ci = lookup(CI_STATES, feed.ci) ?? CI_STATES.unknown;
  const count = list(feed.comments).length;
  const draft = feed.draft
    ? say(
        '発行した版と同じ先端で、下書きのままです。',
        'The PR head is the same as the issued version, and the PR is still a draft.',
      )
    : say(
        '発行した版と同じ先端です。下書きが解除されているため、自動のレビューと修正は行いません。',
        'The PR head is the same as the issued version. The PR is no longer a draft, so automated review and fixes will not run.',
      );
  const result = live ? read(lookup(CI_NOTES, feed.ci) ?? CI_NOTES.unknown) : '';
  return [
    {
      name: say('取り込んだ版', 'Fetched version'),
      // マージを確かめた版は、止まっているようにも、対応が要るようにも見せない。
      tone: live ? 'active' : same && pullPhase(t) === 'merged' ? 'idle' : 'hold',
      label: short(feed.head),
      text: live
        ? draft
        : same
          ? say('発行した版の記録です。', 'This is the record for the issued version.')
          : otherHeadNote(t, feed),
    },
    {
      name: say('GitHub の CI', 'GitHub CI'),
      // ほかの版や、確かめ直せていないときの成功を、今の成功に見せない。
      tone: live ? ci.tone : 'idle',
      label: same && !live ? former(ci.label) : ci.label,
      text: same
        ? result
        : say('今の版の結果ではありません。', 'This is not a result for the current version.'),
    },
    {
      name: say('GitHub の投稿', 'GitHub comments'),
      tone: feed.partial ? 'hold' : 'idle',
      label: feed.partial
        ? say(`${count} 件・一部のみ`, `${amount(count, 'comment')} · partial`)
        : say(`${count} 件`, amount(count, 'comment')),
      text: feed.partial
        ? say(
            '取り込めていない投稿か、権限を確認できていない投稿者があります。ここにないことは、指摘がないことを示しません。',
            'Some comments could not be fetched, or some authors’ permissions could not be confirmed. If something is not here, that does not mean nothing was raised.',
          )
        : say(
            '取り込んだだけでは、承認にも修正の指示にもなりません。',
            'Fetching a comment does not make it an approval or an instruction to make changes.',
          ),
    },
  ];
}

const REVIEW_NOTES: Readonly<Record<PullReviewView['phase'], Text>> = {
  observing: text(
    '観点ごとに順に確認しています。採否はまだ決まっていません。',
    'Checking one perspective after another. Nothing has been decided yet.',
  ),
  deciding: text(
    '報告、投稿、CI を照合しています。採否はまだ決まっていません。',
    'Comparing the reports, comments, and CI. Nothing has been decided yet.',
  ),
  clear: text('レビューの結果で、承認ではありません。', 'This is a review result, not an approval.'),
  attention: text(
    '自動では決めずに止めています。',
    'This is on hold because it was not decided automatically.',
  ),
  fix: text(
    '修正候補はまだ差分にも PR にも反映していません。',
    'The proposed fix has not been applied to the changes or the PR yet.',
  ),
  incomplete: text('問題がないとは扱いません。', 'This does not mean there are no problems.'),
  applied: text(
    '修正を始めた記録です。解消したかは、更新した版で確かめます。',
    'This records that a fix was started. Whether it solved the problem is checked on the updated version.',
  ),
};

/** この画面が知らない CI の結果は、確認できない結果と同じに扱う。 */
const knownCi = (ci: PullFeedView['ci']): PullFeedView['ci'] => (lookup(CI_STATES, ci) ? ci : 'unknown');
const ciLabel = (ci: PullFeedView['ci']): string => CI_STATES[knownCi(ci)].label;

/** 同じ先端でも、CI はレビューを始めた後に変わる。保存した要点は書き換えず、二つの時点を並べる。 */
function ciChange({ pr_feed: feed }: TaskView, { ci, head, summary }: PullReviewView): string {
  if (!summary || !feed || feed.head !== head) return '';
  // 表示名は言語で変わるので、結果の値で比べる。
  if (knownCi(ci) === knownCi(feed.ci)) return '';
  const [start, last] = [ciLabel(ci), ciLabel(feed.ci)];
  return say(
    `CI はレビュー開始時「${start}」、最後の取り込みで「${last}」でした。`,
    `CI was “${start}” when the review started and “${last}” when last fetched.`,
  );
}

const inProgress = ({ phase }: PullReviewView): boolean => phase === 'observing' || phase === 'deciding';
const isActive = (t: TaskView, review: PullReviewView): boolean =>
  inProgress(review) && reviewsPull(t) && running(t);

/** 段階そのものの名前。途中で止まったものと、この画面が知らない段階を、問題なしに見せない。 */
function phaseStatus(t: TaskView, review: PullReviewView): Status & { note: string } {
  if (inProgress(review) && !isActive(t, review))
    return {
      label: say('途中で停止', 'Stopped partway'),
      tone: 'hold',
      note: say(
        '採否は決まっていません。問題がないとは扱いません。',
        'Nothing has been decided. This does not mean there are no problems.',
      ),
    };
  const status = lookup(PULL_REVIEWS, review.phase);
  const note = lookup(REVIEW_NOTES, review.phase);
  if (!status || !note)
    return {
      label: say('結果を判別できず', 'Unrecognized result'),
      tone: 'hold',
      note: say(
        'この画面では判別できない結果です。問題がないとは扱いません。',
        'This screen cannot interpret the result. This does not mean there are no problems.',
      ),
    };
  return { ...status, note: read(note) };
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
  const missing = isActive(t, review)
    ? say('確認を待っています', 'Waiting to be checked')
    : say('この観点の報告はありません', 'There is no report for this perspective');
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
    ciChange:
      change && !settled
        ? sentences(
            change,
            say(
              '次の要点は、書いた時点の記録です。',
              'The review summary is a record from when it was written.',
            ),
          )
        : change,
    summary: settled ? '' : review.summary,
    facts: [
      [
        say('レビューした版', 'Reviewed version'),
        say(
          `${short(review.head)}（この版で ${review.round} 回目）`,
          `${short(review.head)} (review ${review.round} of this version)`,
        ),
      ],
      [say('開始時の CI', 'CI at the start'), ciLabel(review.ci)],
      ...(settled && review.summary
        ? [[say('書いた時点の要点', 'Summary when written'), review.summary] as const]
        : []),
      // Sacty の「修正を依頼」も英語では Request changes なので、GitHub の投稿だと書く。
      ...(demands > 0
        ? [[say('変更の要求', 'Changes requested on GitHub'), say(`${demands} 件`, String(demands))] as const]
        : []),
    ],
    groups: managed(t)
      ? reportGroups(review.reports, judgment, false).map((group) =>
          group.received ? group : { ...group, summary: missing },
        )
      : [],
    advice: managed(t) ? [] : adviceRows(review, missing),
    verdict: verdict
      ? {
          name: say('総合判断', 'Overall decision'),
          tone: isLive(t, review.head) ? (lookup(VERDICT_TONES, verdict) ?? 'idle') : 'idle',
          label: nameOf(VERDICTS, verdict, VERDICTS.pending),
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
      label: opinion ? nameOf(ADVICE, verdict, ADVICE.pending) : say('未着', 'Not received'),
      summary: opinion?.summary ?? missing,
      findings: opinion?.findings,
    };
  });
}

interface Treatment extends Pick<Status, 'tone'> {
  label: Text | string;
  reason: Text | string;
}

/** 今の版のレビューに渡していない投稿の扱い。 */
const OTHERS: Readonly<Record<PostReason, Treatment>> = {
  asked: {
    tone: 'hold',
    label: text('人に確認を依頼', 'A person was asked to check'),
    reason: text(
      '今の版への投稿だと確認できない変更の要求です。レビューには渡さず、人に確認を求めました。',
      'This requests changes, but it could not be confirmed as being for the current version. It was not passed to the automated review. A person was asked to check it instead.',
    ),
  },
  seen: {
    tone: 'hold',
    label: text('以前の確認で参照', 'Used in an earlier check'),
    reason: text(
      '以前のレビューか、人への確認で扱いました。今の版で解消したかの記録はありません。',
      'This was handled in an earlier review or by asking a person. There is no record of whether it is resolved in the current version.',
    ),
  },
  edited: {
    tone: 'hold',
    label: text('編集後・未判定', 'Edited · not judged'),
    reason: text(
      'レビューの後に編集されています。編集後の内容は、今回の判定に含まれません。',
      'This was edited after the review. The edited text is not part of this review result.',
    ),
  },
  late: {
    tone: 'hold',
    label: text('レビュー開始後に追加', 'Added after the review started'),
    reason: text(
      'レビューを始めた後に届いたか、投稿者を確認できた投稿です。今回の判定に含まれません。',
      'This arrived, or its author was confirmed, after the review started. It is not part of this review result.',
    ),
  },
  crowded: {
    tone: 'hold',
    label: text('今回の判定の対象外', 'Not part of this review result'),
    reason: text(
      '一度に確認できる件数の上限で入らなかったか、レビューを始めた後に加わりました。',
      'This was left out by the limit on how many comments can be checked at once, or it was added after the review started.',
    ),
  },
  unreviewed: {
    tone: 'hold',
    label: text('取り込みのみ', 'Fetched only'),
    reason: text(
      '今の版のレビューでは、まだ判定していません。',
      'The review of the current version has not judged this yet.',
    ),
  },
  empty: {
    tone: 'hold',
    label: text('本文なし', 'No text'),
    reason: text(
      '読める本文がないため、レビューに渡していません。GitHub で確認してください。',
      'There is no readable text, so this was not passed to the automated review. Check it on GitHub.',
    ),
  },
  elsewhere: {
    tone: 'idle',
    label: text('別の版への投稿', 'For another version'),
    reason: text(
      '今の版への指摘とは扱いません。まだ当てはまるなら、今の版に投稿し直してください。',
      'This is not treated as a finding on the current version. If it still applies, post it again on the current version.',
    ),
  },
  outdated: {
    tone: 'idle',
    label: text('変更済みの箇所', 'The location has changed'),
    reason: text(
      '投稿の後に箇所が変わったか、対象の版を確認できないため、今の版への指摘とは扱いません。',
      'The location changed after this was posted, or the version it is for could not be confirmed, so this is not treated as a finding on the current version.',
    ),
  },
  refused: {
    tone: 'idle',
    label: text('権限なし', 'No write access'),
    reason: text(
      'このリポジトリに書き込める人の投稿ではないため、レビューに渡していません。',
      'This is not from someone who can write to this repository, so it was not passed to the automated review.',
    ),
  },
  failed: {
    tone: 'hold',
    label: text('権限を未確認', 'Permission not confirmed'),
    reason: text(
      '投稿者の権限を GitHub に照会できなかったため、レビューに渡していません。',
      'The author’s permission could not be looked up on GitHub, so this was not passed to the automated review.',
    ),
  },
  unasked: {
    tone: 'hold',
    label: text('権限を未確認', 'Permission not confirmed'),
    reason: text(
      'このリポジトリに書き込める人の投稿だと確認していないため、レビューに渡していません。',
      'It has not been confirmed that the author can write to this repository, so this was not passed to the automated review.',
    ),
  },
};
const UNKNOWN: Treatment = {
  tone: 'hold',
  label: text('扱いを判別できず', 'Unrecognized handling'),
  reason: text(
    'この画面では判別できない扱いです。GitHub で確認してください。',
    'This screen cannot interpret how this was handled. Check it on GitHub.',
  ),
};

/** レビューに渡した投稿の扱い。投稿ごとの採否は記録されないので、全体の結果から推測しない。 */
function receivedTreatment(t: TaskView, review: PullReviewView, { cut, since }: ReceivedPostView): Treatment {
  const { label } = phaseStatus(t, review);
  return {
    tone: isLive(t, review.head) ? 'active' : 'idle',
    label: say('レビューで参照', 'Used in the review'),
    reason: sentences(
      say(
        `投稿ごとの採否は記録していません。レビュー全体の結果は「${label}」です。`,
        `Decisions on individual comments are not recorded. The result of the review as a whole is “${label}”.`,
      ),
      cut &&
        say('長いため、全文はレビューに渡せていません。', 'It was too long to pass to the review in full.'),
      since === 'gone' && say('最新の取り込みにはありません。', 'It is not in the latest fetch.'),
      since === 'edited' && say('この後に編集されています。', 'It was edited after that.'),
    ),
  };
}

/** 前の語に添える注記。 */
const noted = (ja: string, en: string): string => say(`（${ja}）`, ` (${en})`);

function postRow(t: TaskView, post: PostView, treatment: Treatment): PostRow {
  const { author, body, head, kind, outdated, path, permission, truncated, trusted, updated_at: at } = post;
  const time = Date.parse(at);
  const line = body.trim().replace(/\s+/g, ' ');
  const place = path ? `${path}${post.line === undefined ? '' : `:${post.line}`}` : '';
  const unrecorded = say('記録なし', 'No record');
  const version = head
    ? short(head) +
      (isPublished(t, head)
        ? noted('発行した版', 'issued version')
        : noted('発行した版とは別', 'not the issued version'))
    : unrecorded;
  const { label, reason, tone } = treatment;
  return {
    id: post.id,
    label: read(label),
    tone,
    reason: read(reason),
    title: `${author} · ${nameOf(POST_KINDS, kind, say('投稿', 'Post'))}${
      post.request_changes ? noted('変更の要求', 'changes requested') : ''
    }`,
    body,
    excerpt: [...line].length > EXCERPT ? `${[...line].slice(0, EXCERPT).join('')}…` : line,
    note: truncated
      ? body
        ? say(
            '長い投稿のため、先頭だけを取り込んでいます。',
            'This is long, so only the beginning was fetched.',
          )
        : say('長い投稿のため、本文を取り込んでいません。', 'This is long, so its text was not fetched.')
      : line
        ? ''
        : say('本文はありません。', 'There is no text.'),
    facts: [
      [
        say('投稿者の権限', 'Author’s permission'),
        trusted
          ? say('書き込める人と確認済み', 'Confirmed to have write access')
          : permission === 'refused'
            ? say('書き込み権限なし', 'No write access')
            : say('未確認', 'Not confirmed'),
      ],
      [
        say('場所', 'Location'),
        place
          ? place + (outdated ? noted('変更済みか、対象の版が不明', 'changed, or its version is unknown') : '')
          : say('PR 全体', 'The whole PR'),
      ],
      [say('対象の版', 'For version'), version],
      [say('投稿・編集', 'Posted or edited'), Number.isNaN(time) ? unrecorded : stamp(time)],
    ],
    link: postLink(post.url, t.published_url),
  };
}

/** レビューがまだ判定していない投稿の件数。前に扱ったものを、新しい投稿のように数えない。 */
function leftNote(pending: List<OtherPostView>): string {
  const left = list(pending).filter(({ reason }) => reason !== 'seen').length;
  if (left === 0) return '';
  return say(
    `レビューで判定していない投稿が ${left} 件あります。`,
    `${amount(left, 'comment has', 'comments have')} not been judged in the review.`,
  );
}

/** 今の状況の説明は、上の PR の案内が行う。ここでは同じ文を繰り返さず、続け方だけを示す。 */
function nextSteps(view: DetailView, review: PullReviewView | undefined): string[] {
  const { task: t } = view;
  if (!isOpen(t)) return [];
  const offered = availableActions(view, false);
  const cleanup = offered.includes('cleanup')
    ? say(
        `「${ACTION_LABELS.cleanup}」を選び、残った実行環境を片付けてください。`,
        `Select “${ACTION_LABELS.cleanup}” to clean up the remaining runtime environment.`,
      )
    : '';
  const left = leftNote(view.pull_posts?.pending);
  const steps = (...texts: string[]) => [...texts, left].filter(Boolean);
  // 使えない版では、レビューのどの結果からも、マージや自動の修正に進まない。
  if (isHeld(view))
    return steps(
      say(
        'レビューの結果にかかわらず、この PR はマージしないでください。修正候補があっても、自動では直しません。',
        'Whatever the review result is, do not merge this PR. Even if there is a proposed fix, it will not be applied automatically.',
      ),
      say(
        '上の案内を読み、この依頼を続けるか、この版をやめるかを決めてください。',
        'Read the notice above, then decide whether to continue this task or stop using this version.',
      ),
      cleanup,
    );
  if (reviewsPull(t)) {
    if (running(t)) return [];
    return [
      cleanup ||
        say('GitHub で差分と CI を直接確認してください。', 'Check the changes and CI directly on GitHub.'),
    ];
  }
  const lifted = draftLifted(t);
  // 下書きを解除した PR への修正の依頼は、サーバーが受け付けない。
  // GitHub のレビューにも Request changes があるので、英語では Sacty の操作だと書く。
  const revise = !offered.includes('revise')
    ? ''
    : lifted
      ? say(
          '直すときは、先に GitHub で PR を下書きに戻してください。',
          'To make changes, first convert the PR back to a draft on GitHub.',
        )
      : say(
          `直すときは「${ACTION_LABELS.revise}」で、直す内容を伝えます。`,
          `To make changes, use “${ACTION_LABELS.revise}” in Sacty and describe what to fix.`,
        );
  if (!review)
    return steps(
      sentences(
        lifted
          ? say('自動のレビューは行いません。', 'Automated review will not run.')
          : say(
              '今の版のレビュー結果はまだありません。',
              'There is no review result for the current version yet.',
            ),
        say('GitHub で差分と CI を確認できます。', 'You can check the changes and CI on GitHub.'),
      ),
    );
  const code = openPull(view)?.code;
  switch (review.phase) {
    case 'clear':
      // 指摘がなくても、CI、投稿、PR の状態のどれかが未確認なら、マージに進めるとは書かない。
      return steps(
        code === 'pull_ready'
          ? say(
              'GitHub で差分と CI を確かめ、問題がなければ人が PR をマージします。',
              'Check the changes and CI on GitHub. If there are no problems, a person merges the PR.',
            )
          : '',
      );
    case 'attention':
      return code === 'pull_attention'
        ? steps(
            revise,
            say(
              '直さない場合は、GitHub で差分と CI を確かめてからマージを判断します。',
              'If you leave it as it is, check the changes and CI on GitHub before deciding whether to merge.',
            ),
          )
        : steps(
            say('レビュー結果の保留の理由を確かめてください。', 'Check why the review result is on hold.'),
            revise,
          );
    case 'fix':
      return steps(
        lifted
          ? say(
              '下書きが解除されているため、自動では修正しません。',
              'The PR is no longer a draft, so it will not be fixed automatically.',
            )
          : say(
              'PR が今の版の下書きのままで、投稿と CI をすべて確認でき、自動修正の上限内なら、自動で修正を始めます。',
              'A fix starts automatically only if the PR is still a draft of the current version, all comments and CI could be checked, and the limit on automatic fixes has not been reached.',
            ),
        lifted
          ? revise
          : revise &&
              say(
                `始まらないときや、別の直し方にするときは「${ACTION_LABELS.revise}」を選びます。`,
                `If it does not start, or you want a different fix, select “${ACTION_LABELS.revise}” in Sacty.`,
              ),
      );
    case 'applied':
      return steps(
        say('GitHub で今の版の差分を確かめてください。', 'Check the changes in the current version on GitHub.'),
        revise,
      );
    default:
      return steps(
        code === 'review_incomplete'
          ? ''
          : say(
              'レビューの結果に頼らず、GitHub で差分と CI を直接確認してください。',
              'Do not rely on the review result. Check the changes and CI directly on GitHub.',
            ),
        revise,
      );
  }
}
