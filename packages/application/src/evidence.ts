import type { Manifest, Result } from '@sacty/contracts/job';
import { digest } from '@sacty/contracts/digest';
import { canonicalJson } from '@sacty/contracts/json';
import type { Amendment, Assessment, Brief, Correction, DecisionRecord, Report } from '@sacty/contracts/policy';
import type { PriceBasis } from '@sacty/contracts/pricing';
import type { Object as StoredObject } from '@sacty/contracts/store';
import type {
  Artifact,
  Baseline,
  BehaviorRun,
  CheckRecord,
  Feedback,
  KnowledgePR,
  Pinned,
  PullReview,
  ScheduleRecord,
  Task,
  Version,
} from '@sacty/contracts/task';
import type { Delta, Files } from '@sacty/contracts/worktree';

/**
 * Every object that a task stores, by its name. An object never changes. The
 * task keeps its digest, so that a replaced original is noticed.
 */
export interface Evidence {
  [owner: `pull-owner/${string}`]: string;
  [snapshot: `external-review/${string}`]: import('@sacty/contracts/reviews').PullSnapshot;
  /** The settings fixed at intake, and those that replaced them, by task revision. */
  pin: Pinned;
  [pin: `pin/${number}`]: Pinned;
  /** The files of the base. Empty if the runtime fetches them. */
  base: Files;
  manifest: Manifest;
  /** The files of packed skills, by the digest that the guidance names. */
  [pack: `pack/${string}`]: Files;

  // By the ID of the attempt that produced them.
  /** The answer about the environment, also one that names none, with what it has cost. */
  [selection: `selection/${string}`]: Pick<Result, 'choice' | 'usage'>;
  [original: `original/${string}`]: Files;
  [version: `version/${string}`]: Version;
  [part: `part/${string}`]: Delta;
  [merge: `merge/${string}`]: Delta;
  [proposal: `proposal/${string}`]: Brief;
  [checks: `checks/${string}`]: CheckRecord;
  [review: `review/${string}`]: Assessment;
  [observation: `observe/${string}`]: Report;
  [behavior: `behavior/${string}`]: BehaviorRun;
  [decision: `decision/${string}`]: DecisionRecord;
  /** A ruling after the publication, with all that it answers. The task only keeps the last one. */
  [pull: `pull-review/${string}`]: PullReview;
  [schedule: `schedule/${string}`]: ScheduleRecord;
  /** What came with a report of unmet work. Nobody has verified any of it. */
  [unmet: `unmet/${string}`]: Omit<Result, 'changes' | 'originals'>;
  /** The prices for that attempt, stored with its reservation. Never part of a response. */
  [price: `price/${string}`]: PriceBasis;

  // By the task revision that stored them.
  [amendment: `amendment/${number}`]: Amendment;
  [feedback: `feedback/${number}`]: Feedback;

  /** By reference, as "task@revision". */
  [artifact: `artifact/${string}`]: Artifact;
  /** By the digest of the confirmed preview. */
  [knowledge: `knowledge/${string}`]: KnowledgePR;
  /** By its own digest. A problem for which a review after the publication has led to a repair. */
  [repair: `pull-repair/${string}`]: Omit<Correction, 'refs'>;

  /** By the person, their key and the request that led to this task. The digest of the request. */
  [request: `request/${string}`]: string;

  // By a key that other tasks look for.
  [baseline: `baseline/${string}`]: Baseline;
  [failure: `baseline-failure/${string}`]: Baseline;
  [watch: `watch/${string}`]: string;
}

export type EvidenceName = keyof Evidence;

/** Prepares an object for the next save. The digest of the value is the digest of its bytes. */
export function evidence<Name extends EvidenceName>(name: Name, value: Evidence[Name]): StoredObject {
  return { name, data: Buffer.from(canonicalJson(value)) };
}

export function pinName({ pin_revision: revision }: Pick<Task, 'pin_revision'>): 'pin' | `pin/${number}` {
  return revision === undefined ? 'pin' : `pin/${revision}`;
}

/**
 * Replaces the settings of an unsaved task. Save the returned object together
 * with the task. The earlier settings stay available as evidence.
 */
export function replacePin(next: Task, pinned: Pinned): StoredObject {
  next.pin_revision = next.revision + 1;
  next.pin_digest = digest(pinned);
  return evidence(pinName(next), pinned);
}
