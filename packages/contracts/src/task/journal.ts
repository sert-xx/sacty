import type { ContextVersion } from '../config.js';
import type { Match } from './progress.js';

export const FeedbackMode = {
  /** Look for the same failure in later tasks. */
  watch: 'watch',
  withdraw: 'withdraw',
  reject: 'reject',
  clear: 'clear',
} as const;
export type FeedbackMode = (typeof FeedbackMode)[keyof typeof FeedbackMode];

/** A later assessment by a person. It never alters the original record. */
export interface Feedback {
  /** The displayed revision in a request, and the revision that stored it in a record. */
  revision: number;
  ref: string;
  mode: FeedbackMode;
  reason: string;
}

/** Searches the records, or reads one by its reference. A reference excludes a query and an offset. */
export interface Lookup {
  ref?: string;
  query?: string;
  offset?: number;
  /** Only with the reference of a record that names a version. */
  diff?: boolean;
}

export type RecollectionKind = 'request' | 'brief' | 'amend' | 'answer' | 'schedule' | 'decision' | 'check';

export interface Recollection {
  notes?: Feedback[];
  /** The assessments that can be added now. */
  actions?: FeedbackMode[];
  match?: Match;
  ref: string;
  kind: RecollectionKind;
  title: string;
  revision?: number;
  /** The record no longer applies to the current version or criteria. */
  past?: boolean;
  text: string;
  excerpt?: boolean;
  criteria?: string[];
  conditions_revision?: number;
  candidate_id?: string;
  digest?: string;
  image?: string;
  pin_digest?: string;
  command?: string[];
  /** Zero is a success. Absent for records other than checks. */
  exit?: number;
  truncated?: boolean;
  diagnostic?: string;
}

export interface Journal {
  /** The original text that can be proposed as a shared decision. */
  decision_text?: string;
  /** The trial and the excerpt from which a lesson can be derived. */
  study_trial?: string;
  study_quote?: string;
  diff?: string;
  id: string;
  project: string;
  base: string;
  revision: number;
  context: string;
  context_digest: string;
  context_versions?: ContextVersion[];
  settings_revision?: number;
  backend: string;
  environment?: string;
  /**
   * The fields that only hold the value of the first candidate, because no environment has been
   * chosen yet. `context` stands for its digest and versions as well. Absent once everything is
   * settled, and from an earlier service.
   */
  provisional?: ('environment' | 'context')[];
  entries: Recollection[];
  /** References to records that do not match their stored originals. */
  unavailable?: string[];
  /** The offset of the next page. */
  next?: number;
}
