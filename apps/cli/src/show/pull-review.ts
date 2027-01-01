/**
 * What GitHub and the review of a published version have shown, and what that leaves
 * to a person. None of it is an approval, and only what is about the published commit
 * describes the present. The posts, and what the agents have made of them, come from
 * outside, so each of them stays on one line. Which of them the review has received, and
 * why not, is told by `Detail.pull_posts`, so nothing here selects them again.
 */
import type { Lens, ResponseUse, Verdict } from '@sacty/contracts/policy';
import {
  ActionKind,
  type Detail,
  type PostReason,
  type PullComment,
  type PullFeed,
  type PullPosts,
  type PullReview,
  type ReceivedPost,
  type Task,
} from '@sacty/contracts/task';
import { observerLenses } from '@sacty/domain/policy';
import { orchestrated } from '@sacty/domain/task';

import { reviewsPull, row, shortDigest, watchFailed } from '../extra/output.js';
import { verdictNames } from './judgment.js';
import { brief, oneLine } from './labels.js';
import { awaitsMerge, isHeld } from './pull.js';

/** The rest is only counted. */
const maxPosts = 10;

const checkNames: Readonly<Record<PullFeed['ci'], string>> = {
  none: '報告なし（合格とは扱いません）',
  pending: '実行中（結果は決まっていません）',
  success: '成功（承認とは別です）',
  failure: '失敗',
  unknown: '確認できず（成功とは扱いません）',
};

const phases: Readonly<Record<PullReview['phase'], readonly [name: string, note: string]>> = {
  observing: ['観点ごとに確認中', '採否はまだ決まっていません'],
  deciding: ['総合判断中', '採否はまだ決まっていません'],
  clear: ['要対応の指摘なし', 'レビューの結果で、承認ではありません'],
  attention: ['人の判断待ち', '自動では決めずに止めています'],
  fix: ['修正候補・未反映', 'まだ差分にも PR にも反映していません'],
  incomplete: ['未完了', '問題がないとは扱いません'],
  applied: ['修正を開始', '解消したかは、更新した版で確かめます'],
};

const lensNames: Readonly<Record<Lens, string>> = {
  acceptance: '受け入れ条件',
  scope: '委任範囲',
  maintenance: '既存の動作',
};

const useNames: Readonly<Record<ResponseUse, string>> = {
  fix: '修正',
  keep: '解消と判断',
  dismiss: '見送り',
  ask: '保留・人に確認',
};

/** Nobody has decided on an opinion, so it must not read like a passed review. */
const adviceNames: Readonly<Record<Verdict, string>> = {
  pass: '指摘なし',
  change: '修正の提案',
  unsure: '保留・要判断',
  needs_check: '保留・検証の追加待ち',
  pending: '未判定',
};

const kindNames: Readonly<Record<PullComment['kind'], string>> = {
  comment: 'コメント',
  review: 'レビュー',
  line: '行へのコメント',
};

/** How the review of this version has dealt with a post. */
interface Treatment {
  name: string;
  reason: string;
}

/** Why the review of this version has not received a post. */
const treatments: Readonly<Record<PostReason, Treatment>> = {
  asked: {
    name: '人に確認を依頼',
    reason: '今の版への投稿だと確認できない変更の要求です。レビューには渡さず、人に確認を求めました',
  },
  seen: {
    name: '以前の確認で参照',
    reason: '以前のレビューか、人への確認で扱いました。今の版で解消したかの記録はありません',
  },
  edited: {
    name: '編集後・未判定',
    reason: 'レビューの後に編集されています。編集後の内容は、今回の判定に含まれません',
  },
  late: {
    name: 'レビュー開始後に追加',
    reason: 'レビューを始めた後に届いたか、投稿者を確認できた投稿です。今回の判定に含まれません',
  },
  crowded: {
    name: '今回の判定の対象外',
    reason: '一度に確認できる件数の上限で入らなかったか、レビューを始めた後に加わりました',
  },
  unreviewed: { name: '取り込みのみ', reason: '今の版のレビューでは、まだ判定していません' },
  empty: {
    name: '本文なし',
    reason: '読める本文がないため、レビューに渡していません。GitHub で確認してください',
  },
  elsewhere: {
    name: '別の版への投稿',
    reason: '今の版への指摘とは扱いません。まだ当てはまるなら、今の版に投稿し直してください',
  },
  outdated: {
    name: '変更済みの箇所',
    reason: '投稿の後に箇所が変わったか、対象の版を確認できないため、今の版への指摘とは扱いません',
  },
  refused: {
    name: '権限なし',
    reason: 'このリポジトリに書き込める人の投稿ではないため、レビューに渡していません',
  },
  failed: {
    name: '権限を未確認',
    reason: '投稿者の権限を GitHub に照会できなかったため、レビューに渡していません',
  },
  unasked: {
    name: '権限を未確認',
    reason: 'このリポジトリに書き込める人の投稿だと確認していないため、レビューに渡していません',
  },
};
/** A later service can add a reason. */
const unknownTreatment: Treatment = {
  name: '扱いを判別できず',
  reason: 'ここでは判別できない扱いです。GitHub で確認してください',
};

interface Post extends Treatment {
  comment: PullComment;
}

export function pullReviewLines(detail: Detail): string[] {
  const { id, pr_feed: feed, pr_first: first, pr_review: review } = detail.task;
  if (first !== true || (feed === undefined && review === undefined)) return [];
  return [
    ...feedLines(detail.task),
    ...reviewLines(detail.task),
    ...postLines(detail),
    ...nextLines(detail),
    row('取り込みとレビューの全文', `-json show ${id} の task.pr_feed と task.pr_review`),
  ];
}

/**
 * Why the records of the published version do not tell its present. Undefined while they
 * do. The lines about the pull request already say what has become of it.
 */
function staleNote(task: Task): string | undefined {
  if (!awaitsMerge(task) && !reviewsPull(task)) return 'PR の今の状態ではありません';
  return watchFailed(task) ? 'その後の自動確認に失敗しています' : undefined;
}

/** So that an earlier success, or an earlier call for a person, does not look like a present one. */
function former(name: string): string {
  return `当時は「${name}」`;
}

function feedLines(task: Task): string[] {
  const { pr_feed: feed, pr_previous: previous } = task;
  if (feed === undefined) {
    return [row('GitHub の取り込み', '記録なし', 'PR の投稿と CI は、GitHub で確認します')];
  }
  const { ci, comments, draft, head, partial, status } = feed;
  const same = isPublished(task, head);
  const stale = staleNote(task);
  let note = '発行した版と同じ先端です';
  if (!same) {
    // While a revision has stopped, nothing but the merge of the version before it is kept.
    const earlier = status === 'merged' ? 'マージ済みの、前に発行した版' : '前に発行した版';
    note = `${head === previous ? earlier : '発行した版と違う先端'}の記録です。今の版の状況ではありません`;
  } else if (stale !== undefined) {
    note = `最後に取り込んだときの記録です。${stale}`;
  } else if (!draft) {
    note = '下書きが解除されているため、自動のレビューと修正は行いません';
  }
  const check = checkName(ci);
  const lines = [
    row('GitHub の取り込み', `先端 ${shortDigest(head)}`, note),
    same
      ? row('  CI', stale === undefined ? check : former(check))
      : row('  CI', check, '今の版の結果ではありません'),
    row('  投稿', `${comments.length} 件`, '取り込んだだけでは、承認にも修正の指示にもなりません'),
  ];
  if (partial) {
    lines.push(
      '  取り込めていない投稿か、権限を確認できていない投稿者があります。ここにないことは、指摘がないことを示しません。',
    );
  }
  return lines;
}

function reviewLines(task: Task): string[] {
  const { pr_review: review } = task;
  const none = row('PR のレビュー', '今の版のレビュー結果はありません');
  if (review === undefined) return [none];
  const { comments, head, judgment, round, summary } = review;
  const [name, note] = phaseOf(task, review);
  const repair = handsOver(task, review) ? (review.repair ?? '') : '';
  // A summary that orders a repair leaves them out, so they are counted for every outcome.
  const demands = comments.filter(({ request_changes: demand }) => demand === true).length;
  if (!isPublished(task, head)) {
    return [
      none,
      row('  ほかの版のレビュー', `版 ${shortDigest(head)}`, name, '今の版の結果ではありません'),
      row('    開始時の CI', ...startCheck(task, review)),
      ...(summary === '' ? [] : [row('    当時の要点', brief(summary))]),
      ...(demands === 0 ? [] : [row('    変更の要求', `${demands} 件`)]),
      ...(repair === '' ? [] : [row('    修正の指示', brief(repair))]),
    ];
  }

  const stale = staleNote(task);
  const [label, meaning] =
    stale === undefined ? [name, note] : [former(name), `最後に確認できたときの記録です。${stale}`];
  const lines = [
    row('PR のレビュー', label, `この版で ${round} 回目`, meaning),
    row('  開始時の CI', ...startCheck(task, review)),
  ];
  // It also gives the reason of a hold, so it is never shortened.
  if (summary !== '') lines.push(row('  要点', oneLine(summary)));
  if (demands > 0) lines.push(row('  変更の要求', `${demands} 件`));
  lines.push(...(orchestrated(task) ? reportLines(task, review) : opinionLines(review)));
  if (judgment !== undefined) {
    const { action, corrections = [], verdict } = judgment;
    lines.push(row(`  総合判断 · ${verdictNames[verdict] ?? '未確定'}`, oneLine(action)));
    for (const { example, expected } of corrections) {
      lines.push(row('  修正候補', brief(expected), `問題例 ${brief(example)}`));
    }
  }
  if (repair !== '') lines.push(row('  修正の指示', brief(repair)));
  return lines;
}

/**
 * The checks can go on after the review of a commit has started. Its summary stays as it
 * was written, so a later result is put next to the one that the review began with.
 */
function startCheck({ pr_feed: feed }: Task, { ci, head, summary }: PullReview): string[] {
  const start = checkName(ci);
  const last = feed?.head === head ? checkName(feed.ci) : start;
  if (summary === '' || last === start) return [start];
  return [start, `その後の取り込みでは「${last}」`, '次の要点は、書いた時点の記録です'];
}

/**
 * Whether the implementer has received the proposed repair, or still can. Nobody hands
 * it over once a person has decided otherwise, or once the pull request has ended.
 */
function handsOver(task: Task, { head, phase }: PullReview): boolean {
  if (phase === 'applied') return true;
  return phase === 'fix' && isPublished(task, head) && (awaitsMerge(task) || reviewsPull(task));
}

/** A later service can add a phase. Neither that nor an interrupted review may look like a good end. */
function phaseOf(task: Task, review: PullReview): readonly [name: string, note: string] {
  const { phase } = review;
  const open = phase === 'observing' || phase === 'deciding';
  if (open && !isActive(task)) return ['途中で停止', '採否は決まっていません。問題がないとは扱いません'];
  return phases[phase] ?? ['結果を判別できず', '問題がないとは扱いません'];
}

function reportLines(task: Task, { judgment, reports = {} }: PullReview): string[] {
  const replies = new Map((judgment?.responses ?? []).map((reply) => [reply.ref, reply] as const));
  const missing = isActive(task) ? '確認を待っています' : 'この観点の報告はありません';
  const lines: string[] = [];
  for (const lens of observerLenses()) {
    const report = Object.hasOwn(reports, lens) ? reports[lens] : undefined;
    lines.push(row(`  観点 ${lensNames[lens]}`, report === undefined ? missing : oneLine(report.summary)));
    for (const [ref, { fact, file, line }] of Object.entries(report?.signals ?? {})) {
      const reply = replies.get(ref);
      const use = reply === undefined ? '未判断' : (useNames[reply.use] ?? '未判断');
      lines.push(row(`    ${use}`, brief(`${file}:${line}`), brief(fact)));
      if (reply !== undefined && reply.reason !== '') lines.push(row('      理由', oneLine(reply.reason)));
    }
  }
  return lines;
}

function opinionLines({ opinions = {} }: PullReview): string[] {
  const lines = ['  総合判断の担当がいないため、次は助言です。採否は決めず、自動では修正しません。'];
  for (const lens of observerLenses()) {
    const opinion = opinions[lens]?.opinion;
    const label = `  助言 ${lensNames[lens]}`;
    if (opinion === undefined) {
      lines.push(row(label, '未着'));
      continue;
    }
    lines.push(row(label, adviceNames[opinion.verdict] ?? '未判定', oneLine(opinion.summary)));
    for (const { criterion, detail, file, line, severity } of opinion.findings) {
      const place = brief(`条件 ${criterion} · ${file}:${line}`);
      lines.push(row(`    ${severity === 'must' ? '要修正' : '参考'}`, place, brief(detail)));
    }
  }
  return lines;
}

/** Those that the review of this version has received come first. */
function describePosts(task: Task, { excluded, pending, received }: PullPosts): Post[] {
  const { pr_feed: feed, pr_review: review } = task;
  const posts: Post[] = [];
  if (review !== undefined && isPublished(task, review.head)) {
    for (const entry of received) {
      const treatment = { name: 'レビューで参照', reason: receivedReason(task, review, entry) };
      posts.push(...withComment(review.comments, entry.id, treatment));
    }
  }
  for (const { id, reason } of [...pending, ...excluded]) {
    posts.push(...withComment(feed?.comments ?? [], id, treatments[reason] ?? unknownTreatment));
  }
  return posts;
}

function withComment(comments: readonly PullComment[], id: string, treatment: Treatment): Post[] {
  const comment = comments.find((other) => other.id === id);
  return comment === undefined ? [] : [{ comment, ...treatment }];
}

/** No record says which post was adopted, so this only refers to the outcome of the whole review. */
function receivedReason(task: Task, review: PullReview, { cut, since }: ReceivedPost): string {
  const [name] = phaseOf(task, review);
  const reasons = [`投稿ごとの採否は記録していません。レビュー全体の結果は「${name}」です`];
  if (cut === true) reasons.push('長いため、全文はレビューに渡せていません');
  if (since === 'gone') reasons.push('最新の取り込みにはありません');
  if (since === 'edited') reasons.push('この後に編集されています');
  return reasons.join('。');
}

function postLines({ pull_posts: sorted, task }: Detail): string[] {
  const { pr_feed: feed, pr_review: review, published_url: pull } = task;
  if (sorted === undefined) {
    // An earlier service does not tell. Its posts must not look as if there were none.
    const some = [feed, review].some((record) => (record?.comments ?? []).length > 0);
    const note = '投稿ごとの扱いを、接続先のサービスから受け取れていません。投稿は GitHub で確認してください';
    return some ? [row('投稿の扱い', note)] : [];
  }
  const posts = describePosts(task, sorted);
  const lines = posts.slice(0, maxPosts).flatMap(({ comment, name, reason }, i) => {
    const { author, body, head, kind, line, path, permission, request_changes: demand, trusted } = comment;
    const type = `${kindNames[kind] ?? '投稿'}${demand === true ? '（変更の要求）' : ''}`;
    const right = trusted ? 'を確認済み' : permission === 'refused' ? 'なし' : 'は未確認';
    const place = path === undefined ? 'PR 全体' : brief(line === undefined ? path : `${path}:${line}`);
    const version = head === undefined ? '対象の版の記録なし' : `対象の版 ${shortDigest(head)}`;
    return [
      row(`投稿 ${i + 1}`, name, type, `投稿者 ${brief(author)}`, `書き込み権限${right}`),
      row('  場所', place, version),
      row('  扱い', reason),
      row(comment.truncated === true ? '  本文（先頭だけ取り込み）' : '  本文', brief(body) || 'なし'),
      row('  原文', postUrl(comment.url, pull) ?? 'この PR の投稿だと確認できないため、リンクを示しません'),
    ];
  });
  const left = posts.length - maxPosts;
  return left > 0 ? [...lines, row(`ほかの投稿 ${left} 件`, 'GitHub で確認してください')] : lines;
}

/** A link must not lead anywhere else than to a post on the pull request of this task. */
function postUrl(url: string, pull = ''): string | undefined {
  const place = url.slice(pull.length);
  const same = pull !== '' && url.toLowerCase().startsWith(pull.toLowerCase());
  const known = /^#(?:issuecomment-|pullrequestreview-|discussion_r)[0-9]+$/.test(place);
  return same && known ? `${pull}${place}` : undefined;
}

/** No outcome of a review leads to a merge or to a repair while the version must not be used. */
const heldStep =
  'レビューの結果にかかわらず、この PR はマージしません。修正候補があっても、自動では直しません。上の案内を読み、この依頼を続けるか、この版をやめるかを人が決めます。';

/** While a review runs, or once the pull request has moved on, the lines above already say what to do. */
function nextLines(detail: Detail): string[] {
  const { actions, pull_posts: posts, task } = detail;
  if (!awaitsMerge(task)) return [];
  const { pr_feed: feed, pr_review: review } = task;
  const phase = review !== undefined && isPublished(task, review.head) ? review.phase : undefined;
  const revise = actions.includes(ActionKind.revise) ? '直すなら revise で内容を伝えます。' : '';
  const step = isHeld(detail) ? heldStep : nextStep(phase, revise, feed?.draft !== false);
  const lines = [row('次にできること', step)];
  // What was dealt with before is no news.
  const left = (posts?.pending ?? []).filter(({ reason }) => reason !== 'seen').length;
  if (left > 0) lines.push(`  レビューで判定していない投稿が ${left} 件あります。`);
  return lines;
}

function nextStep(phase: PullReview['phase'] | undefined, revise: string, draft: boolean): string {
  const start = draft
    ? 'PR が今の版の下書きのままで、投稿と CI をすべて確認でき、自動修正の上限内なら、自動で修正を始めます。'
    : '下書きが解除されているため、自動では修正しません。';
  switch (phase) {
    case undefined:
      return 'GitHub で差分と CI を確認できます。';
    case 'clear':
      return 'GitHub で差分と CI を確かめ、問題がなければ人が PR をマージします。';
    case 'attention':
      return `保留の理由を確かめます。${revise}直さないなら、GitHub で差分と CI を確かめてからマージを判断します。`;
    case 'fix':
      return `${start}${revise}先にマージすると、修正候補が入らないままこの依頼は完了します。`;
    case 'applied':
      return `GitHub で今の版の差分を確かめます。${revise}`;
    default:
      return `レビューの結果に頼らず、GitHub で差分と CI を直接確認します。${revise}`;
  }
}

function checkName(ci: PullFeed['ci']): string {
  return checkNames[ci] ?? checkNames.unknown;
}

/** Without a published commit, a revision is on its way and every record is about an earlier version. */
function isPublished({ pr_head: published }: Task, head: string): boolean {
  return published !== undefined && head === published;
}

function isActive(task: Task): boolean {
  return reviewsPull(task) && (task.state === 'queued' || task.state === 'running');
}
