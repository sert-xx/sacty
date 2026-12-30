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

export interface Option {
  name: string;
  purpose?: string;
  context: string;
  confirmed_files?: string[];
}

export interface Choice {
  name: string;
  reason: string;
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

/** The version a repair starts from. */
export const RepairBase = {
  current: 'current',
  original: 'original',
  previous: 'previous',
} as const;
export type RepairBase = (typeof RepairBase)[keyof typeof RepairBase];

export interface Instructions {
  repair_bases?: RepairBase[];
  repeated_sample?: boolean;
  probe_guide?: string;
  comparison?: string;
  options?: Option[];
  languages?: string[];
  mode?: InstructionMode;
  notes_only?: boolean;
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
  /** Paths that may be read. */
  source_paths?: string[];
  max_files?: number;
  max_lines?: number;
  patch?: string;
  evidence?: Check[];
  test_changes?: string;
  /** Observe the code before the verification has finished. Excludes evidence. */
  code_only?: boolean;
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
  /** Set from the first implementation if later decisions receive earlier problems. */
  carry_corrections?: boolean;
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

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  reported_usd?: number;
}

export interface Problem {
  code: string;
  /** Shown to people. Contains neither secrets nor raw process output. */
  message: string;
}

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

/** A problem excludes every regular outcome. The stage determines which one is set. */
export interface Result {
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
export interface Source {
  commit: string;
  github?: string;
  paths?: string[];
  /** Null if and only if the runtime fetches the commit from GitHub. */
  files: Files | null;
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
