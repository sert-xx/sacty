import type { Agent, Auth, Backend, Bundle, ContextVersion, Environment, Project } from '../config.js';
import type { Check, Option } from '../job.js';
import type { Stage } from '../policy.js';
import type { FixedDefinition } from '../project.js';
import type { ContextRecord, ContextSnapshot } from './knowledge.js';

/** The agent of one stage. The authentication holds references to secrets, never their values. */
export interface Assignment {
  agent: Agent;
  auth: Auth;
}

/** Every environment and context that the orchestrator can choose from, fixed at intake. */
export interface Selection {
  /** The stage that follows the choice. */
  then: Stage;
  /** The only part that is shown to the model. */
  choices: Option[];
  profiles: Record<string, Environment>;
  contexts: Record<string, ContextSnapshot>;
  checks: string[][];
}

/** A project without its page targets, whose account and secret references must not be stored. */
export type PinnedProject = Omit<Project, 'pages'> & { pages?: never };

/** The settings of a task, fixed at intake. Not part of any response. */
export interface Pinned {
  /** Only until the environment has been chosen. */
  selection?: Selection;
  /** With the image for the backend below, and without those for other backends. */
  environment?: Environment;
  versions?: ContextVersion[];
  /** Taken from the snapshot of the guidance, like the two fields below. */
  context_record?: ContextRecord;
  context_origins?: string[];
  context_anonymous?: true;
  /** Only for a registered project. The project below was derived from it. */
  definition?: FixedDefinition;
  project: PinnedProject;
  reserved_dirs?: Record<string, true>;
  backend: Backend;
  context: Bundle;
  roles: Partial<Record<Stage, Assignment>>;
  /** In seconds. */
  timeout: number;
}

/** The original output of one verification. */
export interface CheckRecord {
  digest: string;
  checks: Check[];
}
