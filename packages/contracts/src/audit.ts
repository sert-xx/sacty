import type { Creator, CostSummary } from './task.js';

/** The completion event, distinct from the mutable revision of the surrounding task. */
export interface Delivery {
  revision: number;
  previous?: number;
  /** Upper bound for numbered decisions which were recorded without their own task revision. */
  decisions?: number;
  version: string;
  digest?: string;
  head?: string;
}

export type Concern =
  | 'unchecked'
  | 'changed'
  | 'unanswered'
  | 'repeated_return'
  | 'repeated_failure'
  | 'partial_delivery'
  | 'combination'
  | 'incident';
export type Gap = 'missing_evidence' | 'partial_feed' | 'untracked' | 'superseded' | 'no_merge_record';

export interface Trace {
  task: string;
  /** Public recollection reference, only for originals which can be located. */
  ref?: string;
  /** A matching, successful verification predating the previous delivery. Not a failure. */
  prior_check?: true;
  revision?: number;
  digest?: string;
}
export interface Finding extends Trace {
  code: Concern;
}
export interface Limitation extends Trace {
  code: Gap;
}
export interface AuditScan {
  at: number;
  findings: Finding[];
  gaps: Limitation[];
  evidence: Trace[];
}

export interface Incident extends Trace {
  at: number;
  by: Creator;
  note: string;
}
export interface Advice {
  attempt: number;
  at: number;
  state: 'waiting' | 'running' | 'received' | 'unavailable' | 'failed' | 'cleanup' | 'releasing';
  cause?: string;
  improvement?: string;
  limits?: string[];
  reportCount?: number;
  release?: { by: Creator; revision: number };
  cost?: CostSummary;
}
export interface Assessment {
  reports: number;
  at: number;
  by: Creator;
  choice: 'keep' | 'dismiss';
  reason: string;
}
export interface Audit {
  task: string;
  delivery: Delivery;
  scan?: AuditScan;
  reports?: Incident[];
  advice?: Advice;
  prior?: Advice[];
  assessments?: Assessment[];
}
/** Immutable pointers and scalar facts. No copies of files, free text, logs or model output. */
export interface AuditRecord extends Audit {
  anchor?: {
    outputs: number;
    round?: number;
    patch?: {
      id: string;
      digest: string;
      checks: string;
      passed: boolean;
      repairs: number;
      basis?: { digest: string; revision: number; head?: string };
      head?: string;
      foreign?: string;
      publication?: { merged: boolean; incomplete: boolean; mergedHead?: string };
    };
  };
}
export interface AuditView extends Audit {
  /** Optimistic concurrency for the audit only. */
  revision: number;
  current: boolean;
}
export type AuditAction =
  | { kind: 'report'; delivery: number; revision: number; task?: string; ref?: string; note: string }
  | { kind: 'assess'; delivery: number; revision: number; choice: Assessment['choice']; reason: string }
  | { kind: 'retry'; delivery: number; revision: number }
  | { kind: 'rescan'; delivery: number; revision: number }
  | { kind: 'cleanup'; delivery: number; revision: number };

export interface Auditing {
  audit(id: string, delivery?: number, signal?: AbortSignal): Promise<AuditView | undefined>;
  assess(id: string, action: AuditAction, by: Creator, signal?: AbortSignal): Promise<AuditView>;
}
