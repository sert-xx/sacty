import type { Agent, Auth, Material } from './config.js';
import type {
  Amendments,
  Brief,
  DecisionRecord,
  Deliverable,
  Judgment,
  Observation,
  Opinion,
  Order,
  Reports,
  Schedule,
  Stage,
} from './policy.js';
import type { UsageDetails } from './usage.js';
import type { Delta, Files } from './worktree.js';

/** The version of the contract between the controller and one execution. */
export const version = 1;
/** Limits of the encoded JSON in bytes. */
export const maxRequest = 64 * 1024 * 1024;
export const maxResponse = 12 * 1024 * 1024;

/** Identifies one attempt and the environment that hosts it. */
export interface Spec {
  /** The immutable identity of the environment, once it has been observed. */
  instance?: string;
  /** The environment shared by the attempts of one task. */
  runtime?: string;
  /** The runtime fetches the source itself. Requires runtime. */
  remote?: boolean;
  id: string;
  image: string;
  stage: Stage;
  ttl_seconds: number;
}

export const Phase = {
  missing: 'missing',
  starting: 'starting',
  ready: 'ready',
  running: 'running',
  finished: 'finished',
  lost: 'lost',
} as const;
export type Phase = (typeof Phase)[keyof typeof Phase];

/** An observation does not establish the sole cause of a loss. */
export const ObservedReason = { oom: 'oom' } as const;
export type ObservedReason = (typeof ObservedReason)[keyof typeof ObservedReason];

export interface Status {
  /** Only with the missing and lost phases. */
  observed_reason?: ObservedReason;
  /** Progress of a running verification. Never evidence of its completion. */
  passed_checks?: number;
  instance?: string;
  id: string;
  phase: Phase;
  /** Present if and only if the phase is finished. */
  result?: Result;
}

/** Sensitive. Never store it, log it or pass it on a command line. */
export interface Credential {
  mode: Auth['mode'];
  /** Empty only for a Codex connection supplied by the execution environment. */
  value: string;
  base_url?: string;
  region?: string;
  endpoint?: string;
  mantle_path?: string;
}

/** The question is kept because an answer can be as short as "yes". */
export interface Answer {
  question: string;
  answer: string;
  /** The order of the answers. Object keys do not carry it. */
  revision?: number;
}

/** A tool that the work needs, as far as the project states it. */
export interface ToolNeed {
  tool: string;
  /** As it was written, such as ">=24". Absent if no version is stated. */
  version?: string;
  /** The file or the check that states it. */
  source: string;
}

/** The most places that one choice can offer or name. */
export const maxPlaces = 32;
/** The most notes about one place, and the most characters in each of them. */
export const maxPlaceNotes = 2;
export const maxNoteLength = 160;

/** What the project says about one of its places. It is neither confirmed nor an instruction. */
export interface PlaceNote {
  text: string;
  /** The file that says it. */
  source: string;
}

/** A part of the project that may change. That it is listed does not mean that it has to. */
export interface WorkPlace {
  /** Relative to the project. A dot stands for whatever no other place covers. */
  path: string;
  /** What the definitions of this place state. */
  needs?: ToolNeed[];
  /** The names of the dependency definitions found there. Their content is not sent. */
  definitions?: string[];
  /** Only to tell the places apart. Absent if nothing short was found, which says nothing about the place. */
  notes?: PlaceNote[];
}

export interface Option {
  name: string;
  purpose?: string;
  context: string;
  confirmed_files?: string[];
  /** As registered for the environment. Absent if the operator has not stated them. */
  tools?: Record<string, string>;
}

/**
 * Where the checks of a change run, as the operator has registered it. None of
 * this was measured. Without tools, nothing is known about them.
 */
export type CheckEnvironment = Pick<Option, 'name' | 'tools'>;

export interface Choice {
  /** Empty if nothing can be chosen. Only a listed name is ever used. */
  name: string;
  reason: string;
  /** Only without a name. What a person has to supply or register. */
  missing?: string[];
  /**
   * The offered places that the request is about. Empty if it does not settle
   * them, and then there is no name. Absent if no places were offered.
   */
  places?: string[];
}

/**
 * Selected output of an earlier task. It never carries the configuration,
 * credentials, tool permissions or approvals of that task.
 */
export interface Reference {
  /** The text is only a notice, because this worker must not see the original. */
  withheld?: boolean;
  ref: string;
  text: string;
  ancestor?: boolean;
}

/** Consultations use every mode but measure. A verification uses inspect or measure. */
export const InstructionMode = {
  ask: 'ask',
  research: 'research',
  epic: 'epic',
  researchEpic: 'research-epic',
  page: 'page',
  inspect: 'inspect',
  plan: 'plan',
  measure: 'measure',
} as const;
export type InstructionMode = (typeof InstructionMode)[keyof typeof InstructionMode];

/** The most posts that one review of a pull request receives, and the most characters in each of them. */
export const maxPullComments = 8;
export const maxPullCommentLength = 1500;

/**
 * What GitHub shows about the published version. All of it is material from
 * outside: no instruction, no approval, and no replacement for the evidence.
 */
export interface PullReviewInput {
  /** The published commit that the checks and the posts are about. */
  head: string;
  /** The checks on GitHub. `none` if there are none, and `unknown` if they could not be read. */
  ci: 'none' | 'pending' | 'success' | 'failure' | 'unknown';
  /** The text of the posts. Empty if there is nothing new, which says nothing about the change. */
  comments: string[];
}

/** The version a repair starts from. */
export const RepairBase = {
  current: 'current',
  original: 'original',
  previous: 'previous',
} as const;
export type RepairBase = (typeof RepairBase)[keyof typeof RepairBase];

export interface Instructions {
  services?: import('./services.js').ServiceInstruction[];
  /** Previous write attempt, including an empty list when no update was sent. Never proof for this attempt. */
  previous_service_calls?: import('./services.js').ServiceReceipt[];
  inspect_pull?: import('./reviews.js').ReviewAssignment;
  repair_bases?: RepairBase[];
  repeated_sample?: boolean;
  probe_guide?: string;
  comparison?: string;
  options?: Option[];
  languages?: string[];
  /** Only for a choice, like the options. With places, only what belongs to none of them. */
  needs?: ToolNeed[];
  /** Only for a choice, and only if there is more than one. */
  places?: WorkPlace[];
  /** Only for a worker that can propose a change or decides on one. Absent if the task has no environment. */
  environment?: CheckEnvironment;
  mode?: InstructionMode;
  notes_only?: boolean;
  /** This consultation has no code yet, but a person can choose a target after the answer. */
  target_pending?: boolean;
  references?: Reference[];
  title: string;
  request: string;
  criteria: string[];
  /** The criteria before the amendments. Only present with amendments. */
  original_criteria?: string[];
  amendments?: Amendments;
  approved_brief?: Brief;
  previous_proposal?: Brief;
  answers?: Record<string, Answer>;
  human_direction?: string;
  repair?: string;
  /** Paths that may be edited. */
  allowed_paths?: string[];
  /** The only paths that were sent. A worker cannot see whether there is more. Absent without such a limit. */
  source_paths?: string[];
  max_files?: number;
  max_lines?: number;
  patch?: string;
  evidence?: Check[];
  test_changes?: string;
  /** Observe the code before the verification has finished. Excludes evidence. */
  code_only?: boolean;
  /**
   * Only for the review of a published version, by an observer, a reviewer or the
   * decision. Excludes `code_only`, because it states the outcome of checks.
   */
  pull_review?: PullReviewInput;
  lens?: string;
  candidate_digest?: string;
  reports?: Reports;
  author_note?: string;
  prior_decisions?: DecisionRecord[];
  size_notice?: string;
  can_split?: boolean;
  /** The one-based part of a brief that is worked on in parallel. */
  part?: number;
  work_order?: Order;
  can_report_dependency?: boolean;
}

/** Overlays changes on the loaded base without sending the project again. */
export interface Workspace {
  /** The digest of the manifest returned for the base. */
  digest: string;
  delta?: Delta;
}

/** Sent with a verification, which only runs commands. */
export interface NoAgent {
  provider: '';
}

/** Sensitive as a whole, because it can contain a credential. */
export interface Request {
  /** A JSON object in canonical form. Only for a measurement. */
  probe_input?: string;
  discovery?: boolean;
  collect_failures?: boolean;
  progress?: boolean;
  format?: 'biome';
  workspace?: Workspace;
  version: typeof version;
  id: string;
  stage: Stage;
  timeout_seconds: number;
  /** Empty when a workspace is specified. */
  files: Files;
  context: Material;
  agent: Agent | NoAgent;
  credential?: Credential;
  input: Instructions;
  checks?: string[][];
  /**
   * Set from the first implementation if later decisions receive earlier problems. If
   * only the review of a published version has adopted any, set from its repair.
   */
  carry_corrections?: boolean;
  /**
   * Asks for the details of the usage. Only for a stage with an agent. The same
   * attempt can be sent again without it, so it never makes a request another one.
   */
  usage_details?: true;
}

/**
 * Both counts are zero if the summary was ambiguous. Without files, the
 * complete list of the counted files could not be established.
 */
export interface TestSelection {
  count: number;
  skipped?: number;
  files?: string[];
}

export interface Check {
  test_selection?: TestSelection;
  command: string[];
  /** Required. A missing exit code must never be read as success. */
  exit: number;
  output: string;
  truncated: boolean;
  duration_ms: number;
}

/** The totals as the CLI counts them, so the input of two providers does not mean the same. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  reported_usd?: number;
  /** Only if the request that started the attempt has asked for them. Never part of a sum. */
  details?: UsageDetails;
}

export interface Problem {
  code: string;
  /** Shown to people. Contains neither secrets nor raw process output. */
  message: string;
}

/**
 * The only codes of a problem after which another provider may do the same work.
 * Each of them is certain: this provider cannot be used at all, and the attempt
 * has had no effect outside of it. Everything else needs another code, such as a
 * short rate limit, a refusal, words in an output, or a helper that may have run.
 */
export const Outage = {
  /** The CLI is not installed. */
  missing: 'provider_missing',
  /** The login or the key is missing, expired or not accepted. */
  auth: 'provider_auth',
  /** The configured model cannot be used with this login. */
  model: 'provider_model',
  /** The limit of the contract or the balance is used up. */
  quota: 'provider_quota',
} as const;
export type Outage = (typeof Outage)[keyof typeof Outage];

/** Digests of the changes before and after the formatter. */
export interface Formatting {
  before: string;
  after: string;
  count: number;
}

export const SampleStatus = {
  ok: 'ok',
  unstable: 'unstable',
  invalid: 'invalid',
  unavailable: 'unavailable',
  timeout: 'timeout',
} as const;
export type SampleStatus = (typeof SampleStatus)[keyof typeof SampleStatus];

/** One measured operation. */
export interface Sample {
  key: string;
  status: SampleStatus;
  /** A JSON object in canonical form. Present if and only if the status is ok. */
  value?: string;
}

/**
 * Something that the request requires and that could not be done here, such as a
 * query to an external service. An estimate or older data never replaces it. An
 * open point that the request can do without is not one of these.
 */
export interface Unmet {
  /** The name of the unavailable feature, or what else is missing. */
  feature: string;
  /** Why the request cannot be completed without it. */
  reason: string;
  /** What was established nevertheless. Empty if nothing was. */
  done: string;
  /** What is still to be done, so that a person can decide about it. */
  remaining: string;
}

/** A problem excludes every regular outcome. The stage determines which one is set. */
export interface Result {
  /** Transport receipts reported by the Runtime, outside model output. */
  service_calls?: import('./services.js').ServiceReceipt[];
  analysis?: import('./reviews.js').ReviewAnalysis;
  /**
   * Stops the task for a person. A regular outcome is then optional and counts as
   * unverified. Never from a choice or a verification.
   */
  unmet?: Unmet[];
  sample?: Sample;
  schedule?: Schedule;
  dependency?: string;
  question?: string;
  formatting?: Formatting;
  choice?: Choice;
  response?: Deliverable;
  /** The base version of the changed files if the runtime fetched the source. */
  originals?: Files;
  problem?: Problem;
  brief?: Brief;
  summary?: string;
  changes?: Delta;
  checks?: Check[];
  opinion?: Opinion;
  observation?: Observation;
  judgment?: Judgment;
  usage: Usage;
}

/** The base of a workspace. It is loaded once, before any attempt starts. */
/** Each additional remote source is fetched under a separate, validated folder. */
export interface Companion {
  folder: string;
  github: string;
  commit: string;
  paths?: string[];
}
export interface Together {
  root: string;
  others: Companion[];
}
export interface Source {
  together?: Together;
  commit: string;
  github?: string;
  paths?: string[];
  /** Null if and only if the runtime fetches the commit from GitHub. */
  files: Files | null;
  /**
   * The packed skills by their path in the guide directory, as "skills/name/...".
   * They always come from the controller and never become part of the base.
   */
  pack?: Files;
}

/** Describes a file without its content. */
export interface Entry {
  digest: string;
  lines: number;
  bytes: number;
}

/** The only information about the whole tree that a runtime returns. */
export interface Manifest {
  commit: string;
  entries: Record<string, Entry>;
  reserved_dirs?: Record<string, true>;
  excluded?: number;
  /**
   * Describes the pack that has arrived. The runtime computes it from the files,
   * and its digest has to be the one in the material. Absent without a pack.
   */
  pack?: Record<string, Entry>;
}

/** One exchange with a running environment. Source and request exclude each other. */
export interface Command {
  /** Base64. A credential for the first load, only supplied on a local channel. */
  bootstrap?: string;
  runtime: string;
  attempt: string;
  source?: Source;
  request?: Request;
}

export const ReplyErrorCode = {
  conflict: 'conflict',
  invalid: 'invalid',
  needBootstrap: 'need_bootstrap',
  source: 'source',
  credential: 'credential',
} as const;
export type ReplyErrorCode = (typeof ReplyErrorCode)[keyof typeof ReplyErrorCode];

/** A manifest answers a source. Everything else is answered with a status. */
export interface Reply {
  manifest?: Manifest;
  status?: Status;
  error?: ReplyErrorCode;
}
