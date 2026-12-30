import type { Inspection } from '../config.js';
import type { Answer } from '../job.js';
import type { Citation, Deliverable } from '../policy.js';

export const OutputKind = {
  trial: 'trial',
  inspect: 'inspect',
  page: 'page',
  plan: 'plan',
  researchEpic: 'research-epic',
  epic: 'epic',
  research: 'research',
} as const;
export type OutputKind = (typeof OutputKind)[keyof typeof OutputKind];

/** Refers to a stored artifact. */
export interface Output {
  /** Later tasks must not use the artifact. */
  withdrawn?: boolean;
  /** The records whose assessment stopped the use. */
  holds?: string[];
  /** The task and the revision that delivered the artifact, as "task@revision". */
  ref: string;
  kind: OutputKind;
  digest: string;
  title: string;
}

/** A citation bound to the text of its criterion, whose number can change later. */
export interface Basis extends Citation {
  /** The artifact that the source stands for. */
  ref?: string;
  condition?: string;
}

export const TrialStatus = {
  verified: 'verified',
  checkFailed: 'check_failed',
  changesRequested: 'changes_requested',
} as const;
export type TrialStatus = (typeof TrialStatus)[keyof typeof TrialStatus];

/** One candidate at the end of the work. It gives no right to apply or deliver the change. */
export interface Trial {
  candidate: string;
  digest: string;
  status: TrialStatus;
  summary: string;
  decision: string;
  criteria: string[];
  /** The number of mandatory checks. */
  required: number;
  /** The exit codes of the checks that ran. */
  exits: number[];
  notes?: string[];
  basis?: Basis[];
  /** The name and digest of the stored evidence. */
  record: string;
  record_digest: string;
}

export type InspectionStatus = 'pass' | 'difference' | 'unknown';

export interface InspectionItem extends Inspection {
  /** Identifies the inspected source, the scope and the command. */
  rule: string;
  status: InspectionStatus;
  /** Absent if the check did not run. */
  exit?: number;
}

/** Built by the controller from executed checks, never by a model. */
export interface InspectionReport {
  summary: string;
  items: InspectionItem[];
  /** What the inspection does not cover. */
  limit: string;
}

/** An immutable result that later tasks can refer to. */
export interface Artifact {
  trial?: Trial;
  /** Contains or derives from an inspection. Excluded from text for other readers. */
  internal?: boolean;
  /** The only text that may be passed on from an internal artifact. */
  handoff?: string;
  inspection?: InspectionReport;
  ref: string;
  base: string;
  title: string;
  request: string;
  criteria?: string[];
  corrections?: Answer[];
  from?: string[];
  /** Artifacts by the source name used in the citations, such as "@1". */
  cited?: Record<string, string>;
  content: Deliverable;
  /** The text whose lines the citations refer to. */
  source_text?: string;
}
