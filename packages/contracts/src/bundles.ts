import type { Brief } from './policy.js';
import type { Spec, Check } from './job.js';
import type { Creator, Task } from './task.js';
import type { Combination } from './project.js';

export interface TargetWork {
  target: string;
  role: 'change' | 'reference';
  environment?: string;
  /** Wait for verified revisions of these targets before implementing. */
  after?: string[];
}

export interface BundleRequest {
  project: string;
  title: string;
  request: string;
  targets: TargetWork[];
  backend?: string;
  preview?: string;
  /** A pending Jira selection, bound to the same project and exact ticket. */
  ticket?: string;
}

export interface BundleApproval {
  revision: number;
  brief: Brief;
  /** One answer can address the questions of several targets. */
  answer?: string;
  revisions?: Record<string, Brief>;
  /** The order in which people can apply the changes. */
  order: string[];
}

export interface BundleMember extends TargetWork {
  id: string;
  base: string;
}
export interface MemberLink {
  parent: string;
  /** Display only. Only the parent can notify the ticket. */
  ticket_key?: string;
  role: TargetWork['role'];
}
export interface BoundVersion {
  target: string;
  base: string;
  /** Absent for read-only references. */
  candidate?: string;
  digest?: string;
}
export interface CombinationResult {
  key: string;
  versions: BoundVersion[];
  image: string;
  name: string;
  at: number;
  status: 'pass' | 'fail' | 'unavailable';
  checks: Check[];
  message?: string;
}
export interface CombinationRun {
  key: string;
  name: string;
  versions: BoundVersion[];
  spec: Spec;
  deadline: number;
  dispatched?: boolean;
  created?: boolean;
  faults?: number;
  not_before?: number;
  accepted?: boolean;
  loaded?: string;
  /** Remove the instance even if saving an answer or closing the connection failed. */
  result?: CombinationResult;
}
export interface Bundle {
  members: BundleMember[];
  combinations: Record<string, Combination>;
  /** Fixed summaries for the coordinating planner. They confer no authority. */
  findings?: string;
  proposals?: string;
  evidence?: Record<string, string>;
  runners?: Record<string, { reference: string; image: string; registration: string }>;
  approval?: BundleApproval & { by: Creator };
  results: CombinationResult[];
  pending?: CombinationRun;
  /** A failed run is only tried again on explicit request or changed inputs. */
  retry?: string;
  observed?: string;
  issue?: string;
  stopping?: Creator;
}
export interface TargetProgress extends BundleMember {
  state: Task['state'];
  stage: Task['stage'];
  revision: number;
  agent?: string;
  image?: string;
  environment?: string;
  verified: boolean;
  changed?: string;
  head?: string;
  url?: string;
  status?: Task['pr_status'];
  problem?: string;
  proposal?: Brief;
  summary?: string;
  checks: number;
}
export interface CombinationView extends Combination {
  name: string;
  status: CombinationResult['status'] | 'waiting' | 'checking' | 'stale';
  last?: CombinationResult;
}
export interface BundleView {
  targets: TargetProgress[];
  tests: CombinationView[];
  order: string[];
  next?: string;
  merged: number;
  verified: boolean;
  blockers: string[];
}

export interface BundleOperations {
  startBundle(request: BundleRequest, key: string, creator: Creator, signal?: AbortSignal): Promise<Task>;
  approveBundle(id: string, input: BundleApproval, by: Creator, signal?: AbortSignal): Promise<Task>;
  retryCombination(
    id: string,
    revision: number,
    name: string,
    by: Creator,
    signal?: AbortSignal,
  ): Promise<Task>;
}
