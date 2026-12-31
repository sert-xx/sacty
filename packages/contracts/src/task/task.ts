import type { ContextVersion } from '../config.js';
import type { Answer, Check, Problem, Usage } from '../job.js';
import type {
  Amendments,
  Assessment,
  Brief,
  DecisionRecord,
  InternalMode,
  Order,
  Reports,
  Stage,
} from '../policy.js';
import type { DefinitionVersion } from '../project.js';
import type { Basis, Output } from './artifact.js';
import type { AttemptRecord } from './attempts.js';
import type { EnvironmentImage, Preparation } from './environment.js';
import type { Creator, Input, TaskMode } from './input.js';
import type { Feedback } from './journal.js';
import type { KnowledgePR, Study } from './knowledge.js';
import type { PageResult, PendingPage } from './page.js';
import type {
  Attempt,
  BehaviorRun,
  Candidate,
  Part,
  ScheduleRecord,
  SentBack,
  Space,
  Traffic,
  UnmetRecord,
  Verification,
} from './progress.js';

export const State = {
  queued: 'queued',
  running: 'running',
  cleaning: 'cleaning',
  stopping: 'stopping',
  paused: 'paused',
  blocked: 'blocked',
  proposal: 'proposal',
  ready: 'ready',
  approved: 'approved',
  publishing: 'publishing',
  published: 'published',
  delivered: 'delivered',
  canceled: 'canceled',
} as const;
export type State = (typeof State)[keyof typeof State];

/**
 * Adds to the state `published` what has become of the pull request. With
 * `changed`, it no longer has the published version. Only `merged` completes it.
 */
export type PullRequestStatus = 'open' | 'closed' | 'changed' | 'merged';

/** Who stored one revision of a task with an operation of their own. */
export interface Act {
  revision: number;
  /** As the control process established it at that time. Never a credential. */
  by: Creator;
}

/**
 * The stored summary of a request. It is not proof of what a worker returned.
 * Every acceptance or release compares it with the stored originals.
 *
 * Times are in milliseconds since the Unix epoch.
 */
export interface Task {
  id: string;
  revision: number;
  created: number;
  updated: number;
  /** Who made the request. Every new task has it. A record without it stays readable. */
  created_by?: Creator;
  /** Who wrote the issue. Not necessarily the person who made the request. */
  issue_author?: Creator;
  /**
   * The operations of people after the request, in order. The scheduler adds
   * none. An earlier record can lack operations that a person has carried out.
   */
  acts?: Act[];
  input: Input;
  state: State;
  stage: Stage;
  /** The state to enter once the active attempt has been removed. */
  after?: State;
  problem?: Problem;
  /** Stays after the problem until a person has decided about it. */
  unmet?: UnmetRecord;
  /** When the current publication started. */
  action_at?: number;

  // The base and the settings, fixed at intake.
  /** Only for a registered project. */
  definition?: DefinitionVersion;
  base: string;
  /** The number of files left out of the base. */
  excluded: number;
  source_paths?: string[];
  source_digest?: string;
  pin_digest?: string;
  /** The revision that replaced the settings after a choice of environment. */
  pin_revision?: number;
  settings_revision?: number;
  context_digest: string;
  context_versions?: ContextVersion[];
  /** The runtime fetches the base from GitHub. */
  remote_source?: boolean;
  manifest_digest?: string;
  /** Digests of the fetched base files, by the attempt that first changed them. */
  originals?: Record<string, string>;
  github?: string;
  /**
   * A person decides about the change on GitHub, and not here. Fixed at intake and
   * never added later. It is no permission: the settings still have to list the
   * repository when the draft is published.
   */
  pr_first?: true;
  branch: string;
  issue_url?: string;
  demo: boolean;
  /** The project holds documents instead of source code. */
  notes_only?: boolean;
  /** The names of the configured agents. */
  agent_names: Partial<Record<Stage, string>>;
  max_reworks: number;
  /** Later decisions answer every problem that this task has adopted. */
  carry_corrections?: boolean;

  // Execution.
  /**
   * The content behind the image of the backend, for every stage without an
   * environment. Absent in earlier records and until such a stage is prepared.
   */
  base_image?: EnvironmentImage;
  environment?: Preparation;
  workspace?: Space;
  active?: Attempt;
  /** Observations that run at the same time as the active verification. */
  peers?: Attempt[];
  /** A problem that is reported once the peers have finished. */
  deferred_problem?: Problem;
  reworks: number;
  retries: number;
  runs: number;
  /** The plain counts of the CLIs, which count differently. Never calculate an amount from them. */
  usage: Usage;
  /**
   * Every ended attempt of an agent, in the order of their ends. Empty at intake.
   * Absent for a task that was accepted without these records. Never add them
   * later, because a list that misses attempts would look complete.
   */
  attempts?: AttemptRecord[];
  /**
   * The revision in which a person has last handed the task back. A provider that
   * was unavailable before it may be tried again. Only for a task with attempts.
   */
  renewed?: number;
  traffic: Traffic;

  // Consultation.
  /** The mode a person selected later. */
  preference?: TaskMode;
  route_reason?: string;
  internal_mode?: InternalMode;
  /** Only answers after this revision may enter a text for other readers. */
  private_through?: number;
  inspecting?: boolean;

  // The agreement with the person who made the request.
  brief?: Brief;
  proposal_evidence?: Basis[];
  amendments?: Amendments;
  answers?: Record<string, Answer>;
  /** The direction that the author has not answered yet. */
  guidance?: string;
  /** The only files that the requested revision may change. */
  revision_paths?: string[];
  sent_back?: SentBack[];
  /** The version and amendments for which a person approved one repair if it proves necessary. */
  amend_request?: string;
  /** The version and amendments for which a person ordered a repair without another decision. */
  direct_amendment?: string;

  // Parallel work.
  parts?: Part[];
  merge?: Part;
  work_order?: Order;
  schedules?: ScheduleRecord[];
  auto_planned?: boolean;

  // Evidence for the current candidate, followed by its history.
  candidate?: Candidate;
  /** Instructions of the last decision for the next repair. */
  repair?: string;
  /** Digests of the versions produced since the last direction by a person. */
  tried?: string[];
  checks?: Check[];
  check_notes?: string[];
  /** The digest of the version that the checks ran on. */
  checked?: string;
  /** The digest of successful checks. */
  check_seal?: string;
  /** Opinions by lens. Only without an orchestrator. */
  reviews?: Record<string, Assessment>;
  reports?: Reports;
  observation_seal?: string;
  /** Why an observation is repeated, by lens. */
  observer_retries?: Record<string, string>;
  measuring?: BehaviorRun;
  verifications?: Verification[];
  /** The last number of skipped tests, by registered command as numbered in check_order. */
  skip_counts?: Record<string, number>;
  behavior?: BehaviorRun[];
  decisions?: DecisionRecord[];
  feedback?: Feedback[];

  // Results.
  outputs?: Output[];
  published_url?: string;
  /** The commit at the head of the draft as it was published. Only with `pr_first`, like the status below. */
  pr_head?: string;
  /** What the last look at the pull request has shown. Absent until then. */
  pr_status?: PullRequestStatus;
  /**
   * The published commit that a revision continues, in the pull request that
   * `published_url` still names. Set when a person asks for the revision, which
   * removes `pr_head` and `pr_status` until it is published as the child of this
   * commit. A revision that brings back the published content needs no commit, so
   * `pr_head` is then this one again. Absent until the first revision.
   */
  pr_previous?: string;
  page_pending?: PendingPage;
  page_results?: PageResult[];
  study?: Study;
  knowledge_prs?: KnowledgePR[];
}
