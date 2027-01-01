// A project that a Git repository defines. The administrator registers a name
// and a URL, the repository selects, and the settings of the operator decide
// what it may select from. The definition itself never grants anything.

/** The files at the root of the default branch, both read at the same commit. */
export const definitionFiles = {
  project: 'sacty.project.yaml',
  repositories: 'repositories.yaml',
} as const;

/**
 * The base environment of a project that names none. If no environment has been
 * registered under this name, it stands for the image of the backend.
 */
export const defaultBaseEnvironment = 'sacty-base';

/** The layout of guidance in Git. It is always stated, never guessed from the files. */
export const ContextFormat = {
  sactyV1: 'sacty-v1',
  kouba: 'kouba',
} as const;
export type ContextFormat = (typeof ContextFormat)[keyof typeof ContextFormat];

/** Where the guidance of a project is. */
export interface ContextLocation {
  format: ContextFormat;
  /** The URL of another repository. If omitted, the guidance is read at the commit of the definition. */
  repo?: string;
  /** A branch or a tag of that repository. Its default branch if omitted. */
  ref?: string;
  /** Relative to the root of the repository, which is ".". */
  path: string;
}

/** A repository to work on. Every field can only narrow what the operator permits. */
export interface TargetDefinition {
  /** An HTTPS or SSH URL without credentials. */
  repository: string;
  /** The default branch if omitted. */
  branch?: string;
  /** Preferred ones first. If omitted, all permitted ones in the order of the settings. */
  environments?: string[];
  /** Paths that may be read and sent. The whole repository if omitted. */
  source_paths?: string[];
  /** Paths that may be edited, all of them readable. Everything that may be read if omitted. */
  allowed_paths?: string[];
  /** Selects from the checks that the operator has registered. It cannot introduce a command. */
  checks?: string[][];
  /** Operator profile. Never a command or a URL. */
  features?: string;
}

export const ProjectFaultCode = {
  /** No registration has this name. */
  unregistered: 'unregistered',
  /** The name now stands for another URL than the one fixed for a task. */
  moved: 'moved',
  /** Several registrations or targets match. */
  ambiguous: 'ambiguous',
  /** Git could not be read. This does not withdraw a permission. */
  unreachable: 'unreachable',
  /** The registration or a definition file has an error. */
  invalid: 'invalid',
  /** The operator does not permit a repository, an environment or a check. */
  forbidden: 'forbidden',
} as const;
export type ProjectFaultCode = (typeof ProjectFaultCode)[keyof typeof ProjectFaultCode];

/** Why one project or one target cannot be used. It never affects any other. */
export interface ProjectFault {
  code: ProjectFaultCode;
  /** Names the file to correct and who can do it. Contains neither credentials nor a path on the host. */
  message: string;
}

/**
 * Whether a pull request may change the definition of a project in its own
 * repository. Neither reading it nor working on its code implies this.
 */
export type ProposalPermission =
  | {
      /** The only repository that the pull request may go to, as owner/name. */
      github: string;
      fault?: never;
    }
  | { fault: ProjectFault; github?: never };

/** In the selected environment, run the registered argv with one folder per target. */
export interface Combination {
  targets: string[];
  environment: string;
  checks: string[][];
  required: boolean;
}
export interface ProjectDefinition {
  combinations?: Record<string, Combination>;
  /** Faults only block bundles that would need the affected target set. */
  combination_faults?: { name: string; targets?: string[]; message: string }[];
  /** Only for display. The registered name identifies the project. */
  name: string;
  context: ContextLocation;
  /** The environment for work that changes no code. */
  base_environment: string;
  /** Destination names only. A missing list grants no page operation. */
  pages?: string[];
  /** By the name that a request selects. Empty if the project has no code. */
  targets: Record<string, TargetDefinition>;
  /**
   * Targets with an error, which are not in the list above. They still count, so
   * that the only remaining target is never chosen in place of a broken one.
   */
  faults?: Record<string, ProjectFault>;
}

/** Tells which definition was read. It does not permit its use. */
export interface DefinitionVersion {
  /** The registered URL, without credentials. */
  url: string;
  commit: string;
  /** Covers both files, including whether one of them is absent. */
  digest: string;
}

/** The definition that a task keeps using, even if Git cannot be reached any more. */
export interface FixedDefinition extends DefinitionVersion {
  definition: ProjectDefinition;
}
