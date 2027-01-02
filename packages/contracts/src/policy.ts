import type { RepairBase } from './job.js';

/** The kind of work an attempt performs. It selects the instructions and permissions of the worker. */
export const Stage = {
  choose: 'choose',
  respond: 'respond',
  plan: 'plan',
  replan: 'replan',
  implement: 'implement',
  verify: 'verify',
  review: 'review',
  observe: 'observe',
  decide: 'decide',
} as const;
export type Stage = (typeof Stage)[keyof typeof Stage];

/** The perspectives a person can request. A decision cannot change them. */
export const Lens = {
  acceptance: 'acceptance',
  scope: 'scope',
  maintenance: 'maintenance',
} as const;
export type Lens = (typeof Lens)[keyof typeof Lens];

/** The observer that proposes an operation to measure. It never reports a signal. */
export const counterexample = 'counterexample';
export type ObserverName = Lens | typeof counterexample;

/** Reports supplied by the controller. None of them replaces a requested observer. */
export const ControllerReport = {
  /** Warnings about the executed checks. */
  verification: 'verification',
  /** The measured outcome of one operation. */
  comparison: 'comparison',
  /** Problems adopted by earlier decisions. Their signals cite a decision and the number of a correction. */
  earlier: 'earlier',
} as const;
export type ControllerReport = (typeof ControllerReport)[keyof typeof ControllerReport];

/** The most earlier problems that one decision answers. */
export const maxEarlier = 6;
/** The limit of a measured operation, encoded as JSON, in bytes. */
export const maxOperation = 4096;

export const Verdict = {
  pass: 'pass',
  change: 'change',
  unsure: 'unsure',
  /** Only from the orchestrator. No code change can supply a missing check. */
  needsCheck: 'needs_check',
  /** Never returned by a worker. */
  pending: 'pending',
} as const;
export type Verdict = (typeof Verdict)[keyof typeof Verdict];

/** A proposal. It authorizes nothing until a person approves it. */
export interface Brief {
  goal: string;
  criteria: string[];
  approach: string[];
  excludes: string[];
  /** Empty if nothing has to be confirmed. */
  question: string;
  /** Each item of the approach is assigned to a separate worker. */
  parallel?: boolean;
}

/** Replaces or appends one criterion. The revisions of successive amendments increase. */
export interface Amendment {
  /** The task revision that stored the amendment. */
  revision: number;
  /** One-based. One more than the number of criteria appends. */
  number: number;
  /** The exact previous text. Absent when appending. */
  before?: string;
  after: string;
}
export type Amendments = Amendment[];

export const Severity = { must: 'must', note: 'note' } as const;
export type Severity = (typeof Severity)[keyof typeof Severity];

/** Only a must-fix finding can trigger rework. */
export interface Finding {
  severity: Severity;
  /** One-based. */
  criterion: number;
  file: string;
  line: number;
  detail: string;
  evidence: string;
}

/** The reply of a reviewer. Its verdict is pass, change or unsure. */
export interface Opinion {
  verdict: Verdict;
  summary: string;
  findings: Finding[];
}

/** Binds an opinion to the reviewed version. */
export interface Assessment {
  lens: Lens;
  digest: string;
  opinion: Opinion;
}

/** The current conclusion, derived from the evidence of one version. */
export interface Decision {
  verdict: Verdict;
  missing?: ObserverName[];
  /** The perspectives that wait for an answer from a person. */
  questions?: Lens[];
  blockers?: Finding[];
  notes?: Finding[];
}

export interface Signal {
  /** Empty for a measurement, which concerns an operation. */
  file: string;
  /** Zero for a measurement. */
  line: number;
  fact: string;
  impact: string;
  /** Empty if the observer stated none. */
  uncertainty: string;
}

/** The reply of an observer. It never carries a verdict. */
export interface Observation {
  /** The JSON object of a proposed operation. Only from the counterexample observer. */
  probe_input?: string;
  summary: string;
  signals: Signal[];
}

/** Binds an observation to one version. */
export interface Report {
  lens: Lens | ControllerReport;
  /** Identifies the version together with the amendments that applied. */
  digest: string;
  summary: string;
  /** By reference, such as "scope-1". References are local to one version. */
  signals: Record<string, Signal>;
}

/** Reports by the name of their lens. */
export type Reports = Record<string, Report>;

export const ResponseUse = {
  fix: 'fix',
  /** Only for an earlier problem that is resolved and stays on record. */
  keep: 'keep',
  dismiss: 'dismiss',
  ask: 'ask',
} as const;
export type ResponseUse = (typeof ResponseUse)[keyof typeof ResponseUse];

/** The disposition of one signal. */
export interface Response {
  ref: string;
  use: ResponseUse;
  reason: string;
}

export const CorrectionBasis = {
  explicit: 'explicit',
  necessary: 'necessary',
  regression: 'regression',
} as const;
export type CorrectionBasis = (typeof CorrectionBasis)[keyof typeof CorrectionBasis];

/** One observable problem to repair. */
export interface Correction {
  /** The signals that describe the problem. Empty if the orchestrator found it independently. */
  refs: string[];
  basis: CorrectionBasis;
  /** A literal quote, or the previous result for a regression. */
  source: string;
  example: string;
  expected: string;
}

/** The ruling of the orchestrator. Its verdict is never pending. */
export interface Judgment {
  /** Only with a comparison report. */
  repair_from?: RepairBase;
  /** A literal quote that justifies a different answer to the same measurement. */
  reconsider?: string;
  /** JSON Pointers to the values of the measured result that the repair must change. */
  watch?: string[];
  verdict: Verdict;
  action: string;
  responses: Response[];
  corrections?: Correction[];
}

/** Keeps a ruling together with the facts it was based on. */
export interface DecisionRecord {
  /** The task revision that stored the record. Only in tasks whose decisions answer earlier problems. */
  revision?: number;
  /** The revision of the last amendment that applied. */
  conditions_revision?: number;
  id: string;
  candidate_id: string;
  digest: string;
  /** The digest of everything the orchestrator received. */
  inputs: string;
  reports: Reports;
  judgment: Judgment;
}

/**
 * The problems for which the review of a published version has started a repair.
 * They are kept apart from the decisions, whose last one still accepts that version.
 */
export interface PullRepair {
  /** The number of decisions until then. Only a later one answers these problems. */
  decisions: number;
  /** The digest of the published version. */
  digest: string;
  /** The revision of the last amendment that applied, or zero. */
  conditions_revision: number;
  /** As adopted. The references are left out, because the next review replaces those reports. */
  corrections: Omit<Correction, 'refs'>[];
}

/** The order of the remaining work. It never alters the approved brief. */
export interface Schedule {
  reason: string;
  /** Assignments that can run at the same time. Empty if the order needs input from a person. */
  groups: string[][];
}

/** The position in a schedule. Without a schedule, the order is still being decided. */
export interface Order {
  trigger: string;
  completed?: string;
  schedule?: Schedule;
  /** One-based. */
  group?: number;
}

export interface Citation {
  /** One-based. Absent if no criterion corresponds. */
  criterion?: number;
  source: string;
  quote: string;
  fact: string;
  line?: number;
}

export interface Epic {
  title: string;
  audience: string;
  problem: string;
  outcome: string;
  measure: string;
  acceptance: string[];
  excludes: string[];
}

export interface Section {
  heading: string;
  paragraphs: string[];
}

/** Text for readers only. Destinations, evidence and operational notes are never part of it. */
export interface Page {
  title: string;
  intro: string;
  sections: Section[];
}

/** Internal work that may receive an inspection report withheld from other answers. */
export type InternalMode = 'plan' | 'research' | 'epic' | 'research-epic';

/** A read-only answer. The fields that are present determine what was delivered. */
export interface Deliverable {
  actions?: import('./services.js').ServiceCommand[];
  /** Requests the withheld inspection report instead of delivering a result. */
  use_inspection?: InternalMode;
  /** Requests a registered inspection instead of delivering a result. */
  inspect?: boolean;
  reason: string;
  answer: string;
  evidence: Citation[];
  assumptions: string[];
  unknowns: string[];
  epic?: Epic;
  proposal?: Brief;
  page?: Page;
}
