import type { ContextVersion } from '../config.js';
import type { Answer, Check, Problem, Usage } from '../job.js';
import type {
  Amendments,
  Assessment,
  Brief,
  DecisionRecord,
  InternalMode,
  Order,
  PullRepair,
  Reports,
  Stage,
} from '../policy.js';
import type { DefinitionVersion } from '../project.js';
import type { Basis, Output } from './artifact.js';
import type { Development } from './development.js';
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
import type { PullFeed, PullReview } from './pull.js';

export const State = {
  coordinating: 'coordinating',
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
  service_work?: import('../services.js').ServiceWork;
  /** Immutable reference to the last completed edition, including during a revision. */
  delivery?: import('../audit.js').Delivery;
  /** Version actually approved for export, or first published for GitHub review. */
  release_basis?: { digest: string; revision: number; head?: string };
  /** Private, evidence-only analysis. It cannot itself generate another audit. */
  audit_of?: { task: string; delivery: number; reports?: number };
  audit_cleanup?: number;
  operation?: import('../operations.js').Operation;
  preferences?: import('../staffing.js').Preferences;
  bundle?: import('../bundles.js').Bundle;
  group_instruction?: string;
  group_stopped?: true;
  member?: import('../bundles.js').MemberLink;
  origin?: import('../automation.js').Origin;
  jira_report?: import('../automation.js').Report;
  /** A review of someone else's PR never authorizes an implementation or an approval. */
  external_review?: import('../reviews.js').ExternalReview;
  repair_pull?: import('../reviews.js').RepairLink;
  change_risk?: import('../reviews.js').ChangeRisk & { id: string; digest: string; seal?: string };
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
  /** Names selected by the accepted Git definition. No destination data. */
  page_targets?: string[];
  /** Set only when a person gives an existing consultation a working target. */
  development?: Development;
  /** Original path limit for a Git consultation. Null means inherited. Missing on earlier tasks. */
  requested_paths?: string[] | null;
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
  /** A different delivery on the same PR. Never confirms Sacty's patch. */
  foreign_merge?: string;
  /** What the last look at the pull request has shown. Absent until then. */
  pr_status?: PullRequestStatus;
  /**
   * The last automatic look at the pull request has failed. Whatever the task tells
   * about it, also a success, is then only what the looks before have found. Absent
   * once a look has succeeded. Looks only happen in the state `published` and while a
   * revision has stopped, so it says nothing at any other time or after the merge.
   */
  pr_watch_failed?: true;
  /**
   * The last reading of the posts and checks. It only describes the commit in its
   * own `head`, so compare that with `pr_head` before use. Absent until then.
   *
   * While a revision has stopped, a reading is only kept if it shows the merge of the
   * commit in `pr_previous`. That is no approval and no delivery of the revision.
   */
  pr_feed?: PullFeed;
  /**
   * The last review after the publication. Like the reading above, it only
   * describes the commit in its own `head`. Absent until the first one.
   */
  pr_review?: PullReview;
  /**
   * What the repairs of such reviews were started for. It is only ever added to, while
   * the review itself is replaced. Every later decision answers all of it, also without
   * `carry_corrections`. Absent until the first repair, and in earlier records.
   */
  pr_repairs?: PullRepair[];
  /**
   * The published commit that a revision continues, in the pull request that
   * `published_url` still names. Set when a person asks for the revision or when the
   * repair of a review starts. Either removes `pr_head` and `pr_status` until the
   * revision is published as the child of this commit. A revision that brings back
   * the published content needs no commit, so `pr_head` is then this one again.
   * Absent until the first revision.
   */
  pr_previous?: string;
  page_pending?: PendingPage;
  page_results?: PageResult[];
  study?: Study;
  knowledge_prs?: KnowledgePR[];
}
