import type { Sample, Spec, Unmet } from '../job.js';
import type { ObserverName, Schedule, Stage } from '../policy.js';
import type { Delta } from '../worktree.js';
import type { UsedAgent } from './attempts.js';

/** One execution, recorded before it starts so that a restart can find it again. */
export interface Attempt {
  assigned?: true;
  /** Its container must be removed without accepting another result. */
  replaced?: true;
  spec: Spec;
  /** Decided with the reservation. Absent for a verification and in earlier records. */
  agent?: UsedAgent;
  /** The digest of the prices that were fixed with the reservation. The task never holds a rate. */
  price_digest?: string;
  /** The other side has refused to return the details of the usage, so do not ask again. */
  totals_only?: true;
  lens?: ObserverName;
  /** The verification that runs at the same time as this observation. */
  verify_id?: string;
  /** The one-based assignment of parallel work. */
  part?: number;
  /** Identifies the version together with the amendments that applied. */
  digest: string;
  started: number;
  deadline: number;
  created: boolean;
  confirmed: boolean;
  dispatched: boolean;
  /** Consecutive connection failures. */
  faults?: number;
  not_before?: number;
}

/** The execution environment that the attempts of one task share. */
export interface Space {
  spec: Spec;
  loaded: boolean;
  expires: number;
  /** Remove the environment before the next attempt. */
  retire?: boolean;
}

/** Logical JSON payloads. Transport, polling and credentials are not counted. */
export interface Traffic {
  loads: number;
  files: number;
  source_bytes: number;
  sent_bytes: number;
  received_bytes: number;
}

/**
 * What a stage could not do although the request requires it. A task that has
 * this record can be neither delivered, approved nor published. Only a decision
 * by a person removes it.
 */
export interface UnmetRecord {
  /** The attempt that reported it. */
  id: string;
  stage: Stage;
  /** Never empty. */
  items: Unmet[];
}

/** The current version of the change. */
export interface Candidate {
  id: string;
  digest: string;
  paths: string[];
  /** Zero-based positions in paths. Deleted files are excluded. */
  test_indices?: number[];
  added: number;
  deleted: number;
  /** How this version was made. A later reply without an edit does not replace it. */
  summary: string;
  size_notice?: string;
  /** The task revision of the last accepted reply without an edit. */
  kept?: number;
  /**
   * Why that reply left the version as it is, in the words of the author. It is
   * no evidence. Absent in earlier records, and gone with the version.
   */
  reply?: string;
}

/** The content behind a candidate. Its digest identifies the candidate. */
export interface Version {
  delta: Delta;
  patch: string;
}

/** Private, unverified work on one assignment. */
export interface Part {
  /** Absent until the work is accepted. */
  id?: string;
  digest?: string;
  summary?: string;
  /** Why the previous reply was rejected. */
  retry?: string;
  dependency?: string;
}

export interface ScheduleRecord {
  id: string;
  revision: number;
  trigger: string;
  /** The digest of the work that was already merged. */
  draft?: string;
  schedule: Schedule;
}

/** A person asked to revise this version, whether or not it had been verified. */
export interface SentBack {
  revision: number;
  candidate_id: string;
  digest: string;
}

/** A link to a failure tracked in another task. */
export interface Match {
  task: string;
  ref: string;
}

/** The outcome of one verification. Check numbers are one-based, including those used as keys. */
export interface Verification {
  matches?: Record<string, Match>;
  id: string;
  record_digest?: string;
  image?: string;
  pin_digest?: string;
  revision: number;
  candidate_id: string;
  digest: string;
  conditions_revision?: number;
  /**
   * The registered command at each position. Mandatory commands have their
   * zero-based index and conditional commands have negative numbers. Without
   * an order, every position is its own index.
   */
  check_order?: number[];
  count: number;
  /** The first failed check. Absent if every check passed. */
  failed?: number;
  /** Identifies the output of the first failure. Absent if it is not comparable. */
  diagnostic?: string;
  additional_failures?: Record<string, string>;
}

/** The outcome of a comparison between the base and one version. */
export const BehaviorStatus = {
  same: 'same',
  different: 'different',
  /** One of the versions could not be read. */
  unknown: 'unknown',
  /** The base no longer gives its earlier value. */
  unstableBase: 'unstable_base',
  /** No operation applies to this change. */
  skipped: 'skipped',
  /** No usable operation was proposed. */
  noInput: 'no_input',
} as const;
export type BehaviorStatus = (typeof BehaviorStatus)[keyof typeof BehaviorStatus];

/** The movement since the previous version. */
export const BehaviorTrend = {
  unchanged: 'unchanged',
  changed: 'changed',
  returned: 'returned',
} as const;
export type BehaviorTrend = (typeof BehaviorTrend)[keyof typeof BehaviorTrend];

/** One measured operation, with the digests that bind it to a task and a version. */
export interface BehaviorRun {
  id?: string;
  previous_id?: string;
  candidate_id: string;
  digest: string;
  /** Changes with the criteria and the measuring environment. */
  scope: string;
  /** Changes with the version and its verification. */
  binding: string;
  image: string;
  probe_id?: string;
  summary?: string;
  input?: string;
  before?: Sample;
  after?: Sample;
  /** Absent until the measurement is complete. */
  status?: BehaviorStatus;
  trend?: BehaviorTrend;
}
