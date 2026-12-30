import type { Backend, Project } from '../config.js';
import type { Stage } from '../policy.js';
import type { FixedDefinition, ProjectFault } from '../project.js';
import type { OutputKind } from './artifact.js';
import type { Creator, TaskMode } from './input.js';
import type { ContextMaterial } from './knowledge.js';
import type { State } from './task.js';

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

export interface CatalogProject {
  environments: string[];
  /** The names of the page targets, without their configuration. */
  pages: string[];
  /** Empty for a local repository. */
  source: NonNullable<Project['source']> | '';
  branch: string;
  /** Empty without a connection to GitHub. */
  github: string;
  contexts: string[];
  backends: string[];
  source_paths: string[];
  allowed_paths: string[];
  /** Zero for no limit, like max_lines. */
  max_files: number;
  max_lines: number;
}

export interface CatalogBackend {
  kind: Backend['kind'];
  demo: boolean;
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
  /** Without credentials. Absent if the name cannot be used at all. */
  url?: string;
  /** Why the registration itself cannot be used. */
  fault?: ProjectFault;
  /** Absent until somebody has looked at the definition since the start. */
  checked?: ProjectCheck;
}

/** What a registered project defines now, always read for this response. */
export interface ProjectPreview extends FixedDefinition {
  /** Covers the definition and the guidance. A new request can repeat it. */
  preview: string;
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
  /** Either the guidance that a new request would use, or why there is none. */
  context?: ContextMaterial;
  context_fault?: ProjectFault;
  /** What a person should know although it does not hide the project. Written like the fault messages. */
  warnings?: string[];
}

/** The names a request can select. Connection details and secret references are never part of it. */
export interface Catalog {
  projects: Record<string, CatalogProject>;
  /** Projects that Git defines, with none of the names above. */
  registered?: Record<string, RegisteredProject>;
  backends: Record<string, CatalogBackend>;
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
