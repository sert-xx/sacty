import type { Config, Project } from '@sacty/contracts/config';
import type { Survey } from '@sacty/contracts/task';
import type { Delta, Diff, Files, Snapshot } from '@sacty/contracts/worktree';

export interface SurveyedProject {
  report: Survey;
  /** The given files that the project does not have, each of them once. */
  missing(files: readonly string[]): string[];
}

/**
 * The repository of a project, on this host or on GitHub. Only the registered
 * source paths are read, and nothing from the repository is run.
 */
export interface Sources {
  /** The commit that the registered branch points to now. */
  resolve(project: Project, signal?: AbortSignal): Promise<string>;
  /** Only for a repository on this host. The runtime fetches the files of any other. */
  capture(project: Project, commit: string, signal?: AbortSignal): Promise<Snapshot>;
  survey(
    project: Project,
    commit: string,
    environments: Config['environments'],
    signal?: AbortSignal,
  ): Promise<SurveyedProject>;
}

/**
 * Creates a patch and proves that it turns the base into the changed files. The
 * message of a rejection says which limit the change exceeds.
 */
export type CreateDiff = (base: Files, delta: Delta, signal?: AbortSignal) => Promise<Diff>;
