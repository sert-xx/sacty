import type { CorrectionBasis, Decision, Judgment } from '../policy.js';
import type { Event } from '../store.js';
import type { Artifact, Basis, OutputKind } from './artifact.js';
import type { CostSummary } from './attempts.js';
import type { ActionKind, Creator } from './input.js';
import type { Standing } from './standing.js';
import type { Task } from './task.js';

export interface HistoryEvent extends Event {
  /**
   * The person or the token behind the operation. Null if a person acted, but
   * the record does not tell who. Absent if the event does not come from an
   * operation on the existing task.
   */
  by?: Creator | null;
}

/**
 * What a person last asked to revise, and what the author has reported since.
 * All of these are statements. None of them tells what has been adopted.
 */
export interface Exchange {
  /** The request that began the same unfinished revision, only if `asked` is a later one. */
  origin?: HistoryEvent;
  /** The number of requests between these two. Absent if there are none. */
  between?: number;
  asked: HistoryEvent;
  /** The first reply to `asked`, only if a later report has taken its place. */
  first?: HistoryEvent;
  /** The last reply to `asked`. Absent while the author still owes one. */
  latest?: HistoryEvent;
}

/** A post that has reached the workers of the last review. */
export interface ReceivedPost {
  /** Refers to an entry of `pr_review`. */
  id: string;
  /** They did not get the whole text. */
  cut?: true;
  /** The last reading has another text for it, or does not have it any more. */
  since?: 'edited' | 'gone';
}

/**
 * Why a post is no part of what the last review of the published version has received:
 *
 * - `asked`: requests changes, but not surely of this version, so a person was asked
 * - `seen`: a review or a person has got it before, which does not tell whether it is settled
 * - `edited`: the review has received an earlier text of it
 * - `late`: it came, or its author was confirmed, after the review had started
 * - `crowded`: like `late`, or left out because the review was full
 * - `unreviewed`: there is no review of this version yet
 * - `empty`: it has no text
 * - `elsewhere`, `outdated`: about another version, or about a place that has changed
 * - `refused`, `failed`, `unasked`: nobody has confirmed that its author may write here
 */
export type PostReason =
  | 'asked'
  | 'seen'
  | 'edited'
  | 'late'
  | 'crowded'
  | 'unreviewed'
  | 'empty'
  | 'elsewhere'
  | 'outdated'
  | 'refused'
  | 'failed'
  | 'unasked';

export interface OtherPost {
  /** Refers to an entry of `pr_feed`. */
  id: string;
  reason: PostReason;
}

/**
 * How the reviews have treated the posts on the pull request, the latest first. No
 * record tells which single post was adopted, so nothing here does either.
 */
export interface PullPosts {
  /** By the last review, whose `head` can be the one of an earlier version. */
  received: ReceivedPost[];
  /** They can still matter for the published version. */
  pending: OtherPost[];
  /** They say nothing about the published version, or nobody may rely on them. */
  excluded: OtherPost[];
}

export interface Example {
  input: string;
  before: string;
  after: string;
}

/** Examples printed by the same check on the base and on the current version. */
export interface Comparison {
  /** One-based. */
  check: number;
  /** Absent if the comparison was inconclusive. */
  rows?: Example[];
}

/** An edited test that a finding refers to. */
export interface TestEdit {
  file: string;
  line: number;
  ref: string;
}

export interface SourceOutline {
  kind: OutputKind;
  base: string;
  summary: string;
  correction?: string;
  /** Absent if both editions have the same criteria. */
  conditions?: string[];
}

export type QuotePosition = 'same' | 'moved' | 'ambiguous' | 'missing';

/** Compares the literal text only. An unchanged quote does not prove an unchanged conclusion. */
export interface QuoteChange extends Basis {
  /** The artifact that contains the citation. Absent for the result of this task. */
  used_by?: string;
  position: QuotePosition;
  new_line?: number;
}

export type SourceStatus = 'compared' | 'withdrawn' | 'internal' | 'unavailable';

/** A referenced artifact that has a later edition. */
export interface SourceChange {
  ref: string;
  latest: string;
  /** The artifact is only referenced through another one. */
  ancestor?: boolean;
  status: SourceStatus;
  before?: SourceOutline;
  after?: SourceOutline;
  quotes?: QuoteChange[];
}

/** A decision that no longer adopts an earlier repair although the measurement did not confirm it. */
export interface Reconsideration {
  previous: string;
  then: string;
  now: string;
  quote: string;
  reason: string;
}

/** What the summary of a revision tells, for a display in another language. */
export interface RevisedFacts {
  /** The revision with which a person last sent a version back. */
  revision: number;
  /** With `unknown`, a version could not be confirmed, so nothing is known about the changes. */
  comparison: 'same' | 'different' | 'unknown';
  /** An earlier request. The current version has the content that this one was about. */
  restored?: number;
  /**
   * The results for the current version: there are none, they were `renewed` after the
   * request, or `kept` from before it. Absent if the comparison is unknown.
   */
  checks?: 'none' | 'renewed' | 'kept';
}

/** How the current version differs from the one that a person last sent back. */
export interface Revised {
  /** In Japanese. The CLI and earlier clients show it as it is. */
  summary: string;
  /** Absent from an earlier service. */
  facts?: RevisedFacts;
  changed?: string[];
  /** Files that match the base again. */
  dropped?: string[];
}

/** A problem that a decision adopted and a later one retracted. Numbers are one-based. */
export interface Withdrawal {
  decision: number;
  digest: string;
  /**
   * The decision and the correction that adopted the problem. Without a decision, it
   * was the review of a published version.
   */
  from?: number;
  item?: number;
  example: string;
  expected: string;
  basis?: CorrectionBasis;
  source?: string;
  /** The criteria changed between the two decisions. */
  amended?: boolean;
  reason: string;
  /** A person has since rejected the decision that relied on this withdrawal. */
  rejected?: boolean;
}

/** A task with everything derived from it for display. None of it is stored. */
export interface Detail {
  staffing?: import('../staffing.js').StageOptions[];
  coordination?: import('../bundles.js').BundleView;
  source_edit?: import('../automation.js').TextChange;
  current_risk?: import('../reviews.js').ChangeRisk;
  review_comments?: import('../reviews.js').ReviewPost[];
  task: Task;
  history: HistoryEvent[];
  /** The actions that are possible now. */
  actions: ActionKind[];
  /**
   * The same as in the list, which cannot tell whether a source has been stopped. So a
   * `source_warning` comes before whatever this suggests. Absent from an earlier service.
   */
  standing?: Standing;
  decision: Decision;
  judgment?: Judgment;
  /** The current criteria, including every amendment. */
  criteria?: string[];
  artifact?: Artifact;
  test_edits?: TestEdit[];
  comparisons?: Comparison[];
  source_changes?: SourceChange[];
  source_warning?: string;
  /** Equivalent spelling in the current registration when different from the pinned Git URL. */
  page_registration?: string;
  /** A separate preview is required before this task can use a working environment. */
  develop?: 'plan' | 'inspect';
  decision_notice?: string;
  current_behavior_id?: string;
  /** Changed fields by the identifier of the measurement. */
  behavior_differences?: Record<string, string[]>;
  watched_values?: string[];
  reconsideration?: Reconsideration;
  /** Absent if nobody has asked to revise a version, or if other work has begun after that revision. */
  exchange?: Exchange;
  /** Absent without a reading or a review of a pull request, and from an earlier service. */
  pull_posts?: PullPosts;
  revised?: Revised;
  withdrawn?: Withdrawal[];
  /** Absent if the task has no records of its attempts. Then nothing is known about its cost. */
  cost?: CostSummary;
}
