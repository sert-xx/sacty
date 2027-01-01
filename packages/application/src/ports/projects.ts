import type { Config, Project } from '@sacty/contracts/config';
import type { FixedDefinition, ProjectFault } from '@sacty/contracts/project';
import type { ContextSnapshot, NewInput, TaskMode } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';

/** Nothing was fixed. The reason is written for people and never affects another project. */
export interface ProjectRefusal {
  fault: ProjectFault;
}

/** The files of a pack stay outside of the snapshot, which becomes part of many records. */
export interface ProjectGuidance {
  snapshot: ContextSnapshot;
  /** Only if a skill has files of its own. The stages name its digest. */
  pack?: Files;
  fault?: never;
}

/** What the settings of the operator mean for the targets now. No repository of a target is asked for it. */
export interface TargetAccess {
  /** The permitted environments of every target that can be changed, preferred ones first. */
  environments?: Record<string, string[]>;
  /** The repository of each of these targets that is on GitHub, as owner/name. */
  github?: Record<string, string>;
  /** Additional repositories allowed only for diff-based inspection. Never a publication destination. */
  inspect_only?: Record<string, string>;
  /** Those of them without a local copy. Their environment has to fetch the code by itself. */
  fetched?: string[];
  /** Every usable target with a local copy, also one that can only be read. Never the path. */
  local?: string[];
}

/** What a registered repository defines now. The definition and the guidance belong together. */
export interface ProjectReading extends TargetAccess {
  definition: FixedDefinition;
  warnings: string[];
  /** The targets that no request can use now, including those with an error in the definition. */
  faults: Record<string, ProjectFault>;
  /** The other targets that only a question can use, because no environment suits them. */
  read_only?: Record<string, ProjectFault>;
  /** A project whose guidance has an error can still be shown. */
  guidance: ProjectGuidance | ProjectRefusal;
  fault?: never;
}

/** The part of a request that decides what it works on. */
export interface ProjectRequest extends Pick<NewInput, 'target' | 'issue' | 'issue_url'> {
  /** With the default applied. */
  mode: TaskMode;
}

/** Everything that a request needs from the repository, read at the same versions. */
export interface ResolvedProject {
  definition: FixedDefinition;
  guidance: ProjectGuidance;
  /** In the form of a project in the settings. Notes if the request has no target. Never return it from an API. */
  project: Project;
  /** Of all targets, like in a reading, because a confirmed preview has shown all of them. */
  access?: TargetAccess;
  target?: string;
  /** The number, also if the request has the URL of the issue. */
  issue?: number;
  /** The commit to start from. If absent, the branch of the project decides, as for any other project. */
  commit?: string;
  /** Why the other environments cannot be used, by name. */
  excluded?: Record<string, string>;
  fault?: never;
}

/**
 * The projects that Git defines. Every call reads Git anew and never falls back
 * to an earlier version. Whatever it reads was permitted by the operator before.
 */
export interface Projects {
  read(config: Config, name: string, signal?: AbortSignal): Promise<ProjectReading | ProjectRefusal>;
  /** Also decides what the request works on. Unlike above, any fault refuses the request. */
  resolve(
    config: Config,
    name: string,
    request: ProjectRequest,
    signal?: AbortSignal,
  ): Promise<ResolvedProject | ProjectRefusal>;
}
