/**
 * Adopts the results of the review that follows a publication. All of them only
 * reach `pr_review`: the reports, decisions, checks and answers behind the
 * published version stay as they are, and a proposed repair starts elsewhere.
 */
import type { Result, Spec, Unmet } from '@sacty/contracts/job';
import type { Assessment, DecisionRecord, Judgment, Lens } from '@sacty/contracts/policy';
import type { EventDraft, Object as StoredObject } from '@sacty/contracts/store';
import type { PullReview, Task } from '@sacty/contracts/task';
import { validateHandoff } from '@sacty/domain/job';
import {
  aggregate,
  amendmentRevision,
  bindObservation,
  observerLenses,
  repairText,
  validateJudgment,
  validateObservation,
  validateOpinion,
  validLens,
} from '@sacty/domain/policy';
import { criteria, currentDigest, shorten, target } from '@sacty/domain/task';
import { repeatedFix } from '@sacty/domain/verification';

import { confirmDecisions } from '../content.js';
import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import { findEarlier, withEarlier } from '../pulls/posts.js';
import type { Dependencies } from '../service.js';
import { endReview, finish, openReview, stopReview, type Transition } from '../transitions.js';
import { currentVersion } from '../versions.js';
import { confirmLocations } from './locations.js';
import { countUnread, missingLenses, nextRole, pullDecisionInput, trustedComments } from './pull-input.js';
import { activeAttempt, type Turn } from './turn.js';

type ReviewDependencies = Pick<Dependencies, 'tasks'>;

/** What the review states in the end, besides the evidence that it has collected. */
type Conclusion = Pick<PullReview, 'phase' | 'summary' | 'repair'>;

const ciNotes: Readonly<Record<PullReview['ci'], string>> = {
  none: 'GitHub の CI はありません',
  pending: 'GitHub の CI は終わっておらず、結果は未確認です',
  success: 'GitHub の CI は成功しています',
  failure: 'GitHub の CI は失敗しています',
  unknown: 'GitHub の CI の結果は確認できていません',
};

/** Adopts the report of one observer. Without anything to decide, the last one ends the review. */
export async function acceptPullReport(
  deps: ReviewDependencies,
  { task }: Turn,
  { observation }: Result,
): Promise<Transition> {
  const review = reviewOf(task);
  const { lens, spec } = requested(task, review);
  const adopted = checkInput(() => {
    validateObservation(observation);
    if ((observation.probe_input ?? '') !== '') {
      throw new Error('PR のレビューでは、比較する操作を提案できません');
    }
    return observation;
  });
  await confirmLocations(deps, task, adopted.signals, 'source');

  const report = bindObservation(adopted, lens, target(task));
  const updated: PullReview = { ...review, reports: { ...review.reports, [lens]: report } };
  const record = evidence(`observe/${spec.id}`, report);
  const event = { kind: 'observed', detail: `${lens} · ${adopted.summary}` };
  const next = structuredClone(task);
  if (missingLenses(task, updated).length > 0) return goOn(next, updated, event, record);
  if (needsRuling(updated)) {
    next.stage = 'decide';
    return goOn(next, { ...updated, phase: 'deciding' }, event, record);
  }
  const summary = sentences('どの観点からも指摘はありませんでした', ciNotes[updated.ci]);
  return conclude(next, outcome(task, { ...updated, phase: 'clear', summary }), [record]);
}

/**
 * Adopts the opinion of one reviewer. Without an orchestrator, nobody selects
 * among the opinions, so they are advice for a person and never lead to a repair.
 */
export async function acceptPullOpinion(
  deps: ReviewDependencies,
  { task }: Turn,
  { opinion }: Result,
): Promise<Transition> {
  const review = reviewOf(task);
  const { lens, spec } = requested(task, review);
  const count = criteria(task).length;
  const adopted = checkInput(() => {
    validateOpinion(opinion, count);
    return opinion;
  });
  await confirmLocations(deps, task, adopted.findings, 'change');

  const digest = currentDigest(task);
  const assessment: Assessment = { lens, digest, opinion: adopted };
  const opinions: NonNullable<PullReview['opinions']> = { ...review.opinions };
  opinions[lens] = assessment;
  const updated: PullReview = { ...review, opinions };
  const record = evidence(`review/${spec.id}`, assessment);
  const next = structuredClone(task);
  if (missingLenses(task, updated).length > 0) {
    return goOn(next, updated, { kind: 'review', detail: `${lens} · ${adopted.summary}` }, record);
  }

  const { verdict, blockers = [], questions = [] } = aggregate(observerLenses(), digest, count, opinions);
  const open = openPoints(updated);
  if (blockers.length > 0) open.push(`必須の指摘が ${blockers.length} 件あります`);
  if (questions.length > 0) open.push(`判断を保留した観点は ${questions.join('、')} です`);
  const comments = trustedComments(updated).length;
  if (comments > 0) open.push(`コメント ${comments} 件への対応は、人が決めてください`);
  if (verdict === 'pass' && open.length === 0) {
    const summary = sentences('どの観点も合格しました', ciNotes[updated.ci]);
    return conclude(next, outcome(task, { ...updated, phase: 'clear', summary }), [record]);
  }
  const summary = sentences('人の確認が必要です。自動では修正しません', ...open);
  return conclude(next, { ...updated, phase: 'attention', summary }, [record]);
}

/**
 * Adopts the ruling on the reports, the posts and the checks. The posts are no
 * agreement, so a repair still has to quote the request or its criteria.
 */
export async function acceptPullJudgment(
  deps: ReviewDependencies,
  { task, pinned }: Turn,
  { judgment }: Result,
): Promise<Transition> {
  const review = reviewOf(task);
  const { spec } = activeAttempt(task);
  if (nextRole(task, review).lens !== undefined) throw new ApplicationError('snapshot');
  await currentVersion(deps, task);
  await confirmDecisions(deps, task);
  const adopted = checkInput(() => {
    validateJudgment(judgment, review.reports, target(task));
    validateHandoff(pullDecisionInput(task, review), judgment, pinned.context.decide?.rules);
    return judgment;
  });

  const judged: PullReview = { ...review, judgment: adopted };
  const ended = outcome(task, { ...judged, ...concludeRuling(task, spec, judged, adopted) });
  // The evidence states the outcome that people see, but only the posts that the ruling has received.
  const { comments, seen } = judged;
  const record = evidence(`pull-review/${spec.id}`, { ...ended, comments, seen });
  return conclude(structuredClone(task), ended, [record]);
}

/**
 * Ends a review whose worker could not do its work. The task itself has no unmet
 * work, because the published version was already accepted without it.
 */
export function stopUnmetReview(task: Task, result: Result, items: readonly Unmet[]): Transition {
  const { id } = activeAttempt(task).spec;
  const remaining = items.map((item) => `「${item.feature}」${item.remaining}`).join(' / ');
  const message = `レビューに必要な作業を実施できません。未実施の作業：${shorten(remaining, 600)}`;
  return stopReview(structuredClone(task), { code: 'unmet', message }, [evidence(`unmet/${id}`, result)]);
}

function reviewOf(task: Task): PullReview {
  const review = openReview(task);
  if (review === undefined) throw new ApplicationError('snapshot');
  return review;
}

/** The perspective of the active attempt, which has to be the one that comes next. */
function requested(task: Task, review: PullReview): { lens: Lens; spec: Spec } {
  const { lens, spec } = activeAttempt(task);
  if (!validLens(lens) || nextRole(task, review).lens !== lens) {
    throw new ApplicationError('invalid', '依頼したレビュー観点と一致しません');
  }
  return { lens, spec };
}

/** Silence of the observers settles neither a post of a person nor a failed check. */
function needsRuling(review: PullReview): boolean {
  const { ci, reports = {} } = review;
  const signals = Object.values(reports).some((report) => Object.keys(report.signals).length > 0);
  return signals || ci === 'failure' || trustedComments(review).length > 0;
}

/** What no worker can settle, so that the review is never clear in spite of it. */
function openPoints(review: PullReview): string[] {
  const points = review.ci === 'failure' ? [ciNotes.failure] : [];
  const unread = countUnread(review);
  if (unread > 0) points.push(`コメント ${unread} 件は、全文をレビューに渡せていません`);
  return points;
}

function concludeRuling(task: Task, { id }: Spec, review: PullReview, judgment: Judgment): Conclusion {
  const { action, verdict } = judgment;
  const { reports = {} } = review;
  const open = openPoints(review);
  if (verdict === 'change') {
    const { candidate, amendments } = task;
    if (candidate === undefined) throw new ApplicationError('snapshot');
    const entry: DecisionRecord = {
      id,
      candidate_id: candidate.id,
      digest: candidate.digest,
      conditions_revision: amendmentRevision(amendments),
      // Only compared with the earlier decisions, and never stored among them.
      inputs: '',
      reports,
      judgment,
    };
    const recurrence = repeatedFix(task, entry);
    if (recurrence !== undefined) {
      const reason = '以前と同じ修正の繰り返しになるため、人の判断が必要です';
      return { phase: 'attention', summary: sentences(reason, recurrence, action) };
    }
    return { phase: 'fix', summary: sentences(action, ...open), repair: repairText({ judgment, reports }) };
  }
  // A ruling can disagree with a person, but it does not settle what that person has requested.
  const demands = trustedComments(review).filter((post) => post.request_changes === true).length;
  if (demands > 0) open.push(`人による変更の要求 ${demands} 件は、修正に採用していません`);
  if (verdict === 'pass' && open.length === 0) {
    return { phase: 'clear', summary: sentences(action, ciNotes[review.ci]) };
  }
  return { phase: 'attention', summary: sentences(action, ...open) };
}

/** Continues with the next attempt of the same review. */
function goOn(next: Task, review: PullReview, event: EventDraft, record: StoredObject): Transition {
  next.pr_review = review;
  next.retries = 0;
  return finish(next, 'queued', event, [record]);
}

/**
 * What the task keeps of a review that has ended. No worker receives a request for
 * changes of an earlier version, so a review that has found nothing else must not look
 * clear until the next look at GitHub asks a person. That look takes all other outcomes
 * further, because none of them says that nothing is left to do.
 */
function outcome({ pr_feed: feed }: Task, ended: PullReview): PullReview {
  if (ended.phase !== 'clear' || feed === undefined || feed.head !== ended.head) return ended;
  const requests = findEarlier(feed, ended);
  return requests.length === 0 ? ended : withEarlier(ended, requests);
}

function conclude(next: Task, ended: PullReview, objects: readonly StoredObject[]): Transition {
  return endReview(next, ended, { kind: 'pull_review', detail: ended.summary }, objects);
}

function sentences(...texts: string[]): string {
  return texts.map((text) => text.replace(/。$/, '')).join('。');
}
