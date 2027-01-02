import type { Auth, Backend, Project, ProviderName } from '../config.js';
import type { Problem } from '../job.js';
import type { Stage } from '../policy.js';
import type { FixedDefinition, ProjectFault } from '../project.js';
import type { OutputKind } from './artifact.js';
import type { Creator, TaskMode } from './input.js';
import type { ContextMaterial } from './knowledge.js';
import type { Standing } from './standing.js';
import type { PullRequestStatus, State } from './task.js';

/** The body of every response that reports a failure. */
export interface ErrorResponse {
  error: string;
}

export interface OutputRow {
  ref: string;
  kind: OutputKind;
  withdrawn?: boolean;
}

/** The list entry of a task. Requests, logs, findings and answers are never part of it. */
export interface TaskRow {
  targets?: string[];
  outputs?: OutputRow[];
  id: string;
  title: string;
  project: string;
  /** Zero if the request does not come from an issue. */
  issue: number;
  stage: Stage;
  state: State;
  /** In milliseconds since the Unix epoch. */
  updated: number;
  revision: number;
  demo: boolean;
  backend: string;
  mode: TaskMode;
  has_plan: boolean;
  reworks: number;
  /** Absent if the task has no recorded creator. */
  created_by?: Creator;
  /** A person decides about the change on GitHub, and not here. The three fields below need it. */
  pr_first?: true;
  /** What the last look at the pull request has shown. Absent until then. */
  pr_status?: PullRequestStatus;
  /**
   * The published version has replaced another one in the same pull request. It tells
   * neither who wanted that nor what has changed, and nothing about the present state of
   * the pull request. Its absence proves no first version: a revision can bring back the
   * published content, its commit can still be unconfirmed, and an earlier service never
   * tells.
   */
  pr_updated?: true;
  /** Tells a draft that is still to come from one that needs a person. Never the message. */
  problem?: Pick<Problem, 'code'>;
  /** The same as in the detail. Absent from an earlier service. */
  standing?: Standing;
}

/** A place in the order of the list. Every entry of the list, also a damaged one, names its own. */
export interface TaskPosition {
  /** In milliseconds since the Unix epoch. */
  updated: number;
  id: string;
}

/**
 * One part of the tasks that follow a place in the list, the most recently updated
 * first. A task that changes moves to the front of the list, so it can be missing here.
 */
export interface OlderTasks {
  /** Can be empty although a later part has more. Damaged tasks are never left out. */
  rows: (TaskRow | DamagedTask)[];
  /** Where to go on. Absent once every task has been looked at. */
  next?: TaskPosition;
}

/**
 * Stands in a list for a task whose content cannot be restored. It holds only
 * what is stored outside of the content.
 */
export interface DamagedTask {
  id: string;
  /** The last stored state. Nothing moves the task on from it. */
  state: State;
  revision: number;
  /** In milliseconds since the Unix epoch, like `updated`. */
  created: number;
  updated: number;
  /** Always absent, because the creator is a part of the content. */
  created_by?: undefined;
  /** Names the task and explains what a person can do. */
  damaged: string;
}

/**
 * What can be shown of the image that the settings name. Neither the registry nor
 * the path in it is part of it. It never tells which content has really run: a
 * task fixes that later, as `resolved` of its environment or as its `base_image`.
 */
export interface ImageLabel {
  /** The last part of the name. Absent if the settings only give the ID of the image. */
  name?: string;
  tag?: string;
  /**
   * The first 12 digits of the digest. Only if the settings fix the content.
   * Without it, the tag can stand for other content once a task is prepared.
   */
  digest?: string;
}

export interface RunImage extends ImageLabel {
  /** Covers this image and its backend. A new request can repeat it as `run`. */
  preview: string;
}

/**
 * What the settings offer for one choice of code on one backend. Whether an
 * environment suits the code is only decided by a survey or a request.
 */
export type RunChoice =
  | {
      /**
       * Covers the backend, the base image and the environments below with their order
       * and their images. A new request can repeat it as `run`.
       */
      preview: string;
      /**
       * For every step without an environment, including the choice of one. Absent if
       * the settings do not tell the content. For a registered project, this backend
       * then refuses each request with such a step.
       */
      base?: RunImage;
      /** By name. The order of preference is that of the list of names, not of this table. */
      environments: Record<string, RunImage>;
      /** Why the other permitted environments cannot be used here, by name. */
      missing?: Record<string, string>;
      problem?: never;
    }
  | {
      /** Why no request for this code can use the backend. */
      problem: string;
      preview?: never;
      base?: never;
      environments?: never;
      missing?: never;
    };

export interface ProjectFeatures {
  inspections: string[];
  comparison: boolean;
  carry_corrections: boolean;
}

export interface CatalogProject {
  features?: ProjectFeatures;
  /**
   * Covers where the code is read, which parts may be read and changed, and where a
   * change goes by itself. A new request can repeat it. It never depends on a path of
   * the host. Absent from an earlier service.
   */
  preview?: string;
  environments: string[];
  /** The names of the page targets, without their configuration. */
  pages: string[];
  /** Empty for a local repository. */
  source: NonNullable<Project['source']> | '';
  branch: string;
  /** Empty without a connection to GitHub. */
  github: string;
  /**
   * A verified change becomes a draft on this repository before anybody approves
   * it. Only the answer for this project, never the list of the operator.
   */
  pr_first?: true;
  contexts: string[];
  backends: string[];
  /** By the name of each permitted backend. Absent from an earlier service. */
  runs?: Record<string, RunChoice>;
  source_paths: string[];
  allowed_paths: string[];
  /** Zero for no limit, like max_lines. */
  max_files: number;
  max_lines: number;
}

export interface CatalogBackend {
  kind: Backend['kind'];
  /** Whether its own image only answers with fixed examples. */
  demo: boolean;
  /**
   * The environments that only answer with fixed examples here. The image of an
   * environment replaces that of the backend. Absent without any.
   */
  demo_environments?: string[];
}

/**
 * An AI that can receive a request and its code. It only tells the kind of the
 * connection, never an address or a reference.
 */
export interface CatalogRecipient {
  provider: ProviderName;
  auth: Auth['mode'];
}

/** The outcome of the last look at a definition. A request never relies on it. */
export interface ProjectCheck {
  /** In milliseconds since the Unix epoch. */
  at: number;
  /** The display name in the definition. */
  title?: string;
  commit?: string;
  fault?: ProjectFault;
}

/** A project that Git defines. The list shows it without waiting for Git. */
export interface RegisteredProject {
  /** Names only, before the intersection with a task's fixed selection. */
  pages?: string[];
  /** Without credentials. Absent if the name cannot be used at all. */
  url?: string;
  /** Why the registration itself cannot be used. */
  fault?: ProjectFault;
  /** Absent until somebody has looked at the definition since the start. */
  checked?: ProjectCheck;
}

/** Why new requests would be refused now, although the project can be read. */
export interface ProjectStop {
  /** What is refused, and who can do what about it. Short enough to be always shown. */
  message: string;
  /** The causes in detail, for whoever corrects them. */
  reasons?: string[];
}

/** What a registered project defines now, always read for this response. */
export interface ProjectPreview extends FixedDefinition {
  /** Effective, public names. No commands, destination URLs or credentials. */
  pages?: string[];
  features?: Record<string, ProjectFeatures>;
  /**
   * Covers the definition, the guidance, the recipients and the fields `local` and
   * `pr_first`. A new request can repeat it.
   */
  preview: string;
  /** Like those of the catalog. Absent from an earlier service. */
  recipients?: CatalogRecipient[];
  /** Targets that no request can use now, including those with an error in the definition. */
  faults?: Record<string, ProjectFault>;
  /**
   * Targets that a question can read, although no environment suits them, and why
   * any other request is refused. None of them is among the faults.
   */
  read_only?: Record<string, ProjectFault>;
  /**
   * The environments that a request can name for each of the other targets,
   * preferred ones first. Whether one fits the code and has an image for a
   * backend is only decided by a survey or a request.
   */
  environments?: Record<string, string[]>;
  /**
   * For work without a target, by the name of the backend. The confirmed preview
   * does not cover it, like the next field. Absent from an earlier service.
   */
  runs?: Record<string, RunChoice>;
  /** The same for every target that is not among the faults, by its name and then by backend. */
  target_runs?: Record<string, Record<string, RunChoice>>;
  /**
   * The targets whose verified change becomes a draft before anybody approves it,
   * and the repository that receives it, as owner/name. Absent without any.
   */
  pr_first?: Record<string, string>;
  /** Registered Enterprise Server repositories, by target. */
  enterprise?: Record<string, string>;
  /**
   * The targets whose code is read from a copy that the operator has placed on the
   * host of the service, instead of from their repository. Only their names, never
   * the place of a copy. Absent without any.
   */
  local?: string[];
  /** Either the guidance that a new request would use, or why there is none. */
  context?: ContextMaterial;
  context_fault?: ProjectFault;
  /**
   * The only backends that accept a request, the default one first, because the
   * others cannot receive the files of the skills in use. Never empty. Absent if
   * the backend makes no difference.
   */
  pack_backends?: string[];
  /** Does not repeat the faults above. */
  stops?: ProjectStop[];
  /**
   * What a person should know although it stops nothing. The first sentence of
   * each makes sense alone, so that a client can show the rest on demand.
   */
  warnings?: string[];
}

/** The names a request can select. Connection details and secret references are never part of it. */
export interface Catalog {
  has_operations?: true;
  ticket_sites?: import('../services.js').TicketSite[];
  services?: import('../services.js').ServiceChoice[];
  projects: Record<string, CatalogProject>;
  /** Projects that Git defines, with none of the names above. */
  registered?: Record<string, RegisteredProject>;
  backends: Record<string, CatalogBackend>;
  /**
   * The first one starts every new request. Another one can take over its work.
   * Empty if no AI is connected or every answer is simulated. Absent from an
   * earlier service, which does not tell. It permits nothing.
   */
  recipients?: CatalogRecipient[];
  /** The default context and backend. */
  context: string;
  backend: string;
  concurrency: number;
  max_reworks: number;
  /** Empty without an orchestrator. */
  orchestrator: string;
  /** Whether the administrative operations are enabled. */
  manage: boolean;
  /** The contexts with editable layers. Empty unless manage is set. */
  git_profiles: string[];
}

export type SharingMode = 'stop' | 'resume';

/** Stops or resumes the use of an artifact by later tasks. */
export interface SharingRequest {
  revision: number;
  mode: SharingMode;
}
