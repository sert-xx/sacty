import type { CorrectionBasis, Decision, Judgment } from '../policy.js';
import type { Event } from '../store.js';
import type { Artifact, Basis, OutputKind } from './artifact.js';
import type { CostSummary } from './attempts.js';
import type { ActionKind, Creator } from './input.js';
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

/** How the current version differs from the one that a person last sent back. */
export interface Revised {
  summary: string;
  changed?: string[];
  /** Files that match the base again. */
  dropped?: string[];
}

/** A problem that a decision adopted and a later one retracted. Numbers are one-based. */
export interface Withdrawal {
  decision: number;
  digest: string;
  /** The decision and the correction that adopted the problem. */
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
  task: Task;
  history: HistoryEvent[];
  /** The actions that are possible now. */
  actions: ActionKind[];
  decision: Decision;
  judgment?: Judgment;
  /** The current criteria, including every amendment. */
  criteria?: string[];
  artifact?: Artifact;
  test_edits?: TestEdit[];
  comparisons?: Comparison[];
  source_changes?: SourceChange[];
  source_warning?: string;
  decision_notice?: string;
  current_behavior_id?: string;
  /** Changed fields by the identifier of the measurement. */
  behavior_differences?: Record<string, string[]>;
  watched_values?: string[];
  reconsideration?: Reconsideration;
  /** Absent if nobody has asked to revise a version, or if other work has begun after that revision. */
  exchange?: Exchange;
  revised?: Revised;
  withdrawn?: Withdrawal[];
  /** Absent if the task has no records of its attempts. Then nothing is known about its cost. */
  cost?: CostSummary;
}
