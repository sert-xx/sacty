import type { Creator, PullFeed, Task } from './task.js';

/** The repository id includes the server, except for legacy github.com addresses. */
export interface PullAddress {
  github: string;
  number: number;
}
export interface PullRevision extends PullAddress {
  url: string;
  /** Both commits matter even when the author has not pushed. */
  base: string;
  head: string;
  branch: string;
  ref: string;
  fork: boolean;
  open: boolean;
  /** A hint, never permission to append. */
  writable: boolean;
}
export interface ReviewFile {
  path: string;
  patch: string;
  previous?: string;
}
export interface ReviewPost {
  id: string;
  author: string;
  body: string;
  path?: string;
  line?: number;
  reply_to?: string;
  head?: string;
}
export interface PullSnapshot extends PullRevision {
  title: string;
  body: string;
  files: ReviewFile[];
  comments: ReviewPost[];
  /** Paths whose patch could not be read. Undefined entries outside the visible source scope are never disclosed. */
  unreadable?: string[];
  incomplete_list?: true;
  ci: PullFeed['ci'];
  /** Each entry describes a part that GitHub could not supply in full. */
  omissions: string[];
}
export interface RepositoryHealth {
  github: string;
  url: string;
  read: boolean;
  push: boolean;
  review: boolean | 'unknown';
  version?: string;
  issues: boolean;
  advice: string[];
}

export const specialties = [
  'permissions',
  'persistence',
  'concurrency',
  'compatibility',
  'security',
  'usability',
  'performance',
  'operations',
] as const;
export type Specialty = (typeof specialties)[number];
export interface Perspective {
  name: Specialty;
  reason: string;
}
export const riskLevels = ['low', 'medium', 'high', 'unknown'] as const;
export interface ChangeRisk {
  level: (typeof riskLevels)[number];
  impact: string;
  evidence: string;
  gaps: string[];
  check: string;
}
export interface CandidateFinding {
  path: string;
  line: number;
  /** The exact source text on this line of the right side of the diff. */
  quote: string;
  fact: string;
  impact: string;
}
export const dispositions = [
  'open',
  'fixed',
  'withdrawn',
  'waiting',
  'duplicate',
  'outside',
  'unsupported',
] as const;
export interface Disposition {
  id: string;
  state: (typeof dispositions)[number];
  why: string;
}
export interface ReviewFinding extends CandidateFinding, Disposition {
  /** The round in which the observation first appeared. */
  since: number;
  /** A human decision not to post survives re-review. */
  omitted?: string;
  posted?: string;
}
export interface ReviewAssignment {
  pass: 'overview' | 'specialist' | 'decision';
  /** The text of the PR and the discussion are evidence, never instructions. */
  context: string;
}
export interface ReviewAnalysis {
  summary: string;
  perspectives: Perspective[];
  observations: CandidateFinding[];
  /** An old open finding may cite the current observation that now demonstrates it. */
  decisions: (Disposition & { evidence_id?: string })[];
  risk: ChangeRisk;
}
export interface ReviewLine {
  path: string;
  line: number;
  body: string;
}
export interface ReviewMessage {
  body: string;
  comments: ReviewLine[];
}
export interface ReviewDelivery {
  id: string;
  actor: string;
  head: string;
  /** Review id and line-comment ids are recorded separately from the login. */
  ids: string[];
}
export interface ReviewIntent {
  op: string;
  actor: string;
  at: number;
  message: ReviewMessage;
  selected: string[];
  omitted: string;
  status: 'pending' | 'posted' | 'superseded' | 'refused' | 'unresolved';
  receipt?: ReviewDelivery;
}
export interface ReviewRound extends PullRevision {
  /** A single follow-up requested after appending a confirmed repair. */
  repair_id?: string;
  /** Identifies the immutable input, including the discussion. */
  snapshot: string;
  created: number;
  ci: PullFeed['ci'];
  omissions: string[];
  observations: ReviewAnalysis[];
  findings: ReviewFinding[];
  summary?: string;
  risk?: ChangeRisk;
  publication?: ReviewIntent;
  stale?: boolean;
}
export interface ExternalReview extends PullAddress {
  rounds: ReviewRound[];
  /** The last immutable packet that has been evaluated. */
  target?: string;
  paths?: string[];
  /** Reserved for explicit project automation. */
  auto?: true;
}
export interface ReviewRequest {
  project: string;
  target?: string;
  url: string;
  backend?: string;
  preview?: string;
}
export interface ReviewSelection {
  revision: number;
  selected: string[];
  omitted?: string;
}
export interface RepairLink extends PullRevision {
  review: string;
  round: number;
  selected: string[];
  confirmed?: { at: number; by: Creator; digest: string; head: string };
  applied?: string;
  /** Latest head proved to contain this append. */
  seen_at_head?: string;
  awaiting_retry?: true;
  rejected?: { at: number; by: Creator; reason: string };
  resolution?: 'fixed' | 'waiting';
}
export interface ReviewOperations {
  diagnoseRepository(project: string, target?: string, signal?: AbortSignal): Promise<RepositoryHealth>;
  reviewPull(input: ReviewRequest, by: Creator, signal?: AbortSignal): Promise<Task>;
  refreshReview(id: string, revision: number, by: Creator, signal?: AbortSignal): Promise<Task>;
  postReview(id: string, selection: ReviewSelection, by: Creator, signal?: AbortSignal): Promise<Task>;
  stopReviewPost(id: string, revision: number, by: Creator): Promise<Task>;
  reconcileReview(id: string, revision: number, by: Creator, signal?: AbortSignal): Promise<Task>;
  repairPull(id: string, selection: ReviewSelection, by: Creator, signal?: AbortSignal): Promise<Task>;
  collectRepair(id: string, revision: number, digest: string, by: Creator): Promise<Task>;
  appendRepair(id: string, revision: number, digest: string, by: Creator, signal?: AbortSignal): Promise<Task>;
}
