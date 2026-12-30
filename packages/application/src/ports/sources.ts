import type { Config, Project } from '@sacty/contracts/config';
import type { PlaceNote, ToolNeed } from '@sacty/contracts/job';
import type { Survey } from '@sacty/contracts/task';
import type { Delta, Diff, Files, Snapshot } from '@sacty/contracts/worktree';
import type { Requirements } from '@sacty/domain/project';

export interface SurveyedProject {
  report: Survey;
  /** The basis for a decision between the candidates of the report. */
  requirements: Requirements;
  /** The given files that the project does not have, each of them once. */
  missing(files: readonly string[]): string[];
  /**
   * What the project says about each of the given paths, for whoever has to tell
   * them apart. It can read one more file, so it is only called if that matters.
   * The signal of the survey applies. `unread` is a file that could have said more.
   */
  describePlaces(paths: readonly string[]): Promise<{ notes: Record<string, PlaceNote[]>; unread?: string }>;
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
  /**
   * Looks near the allowed paths of the project. The environments have to be those of one backend.
   * See `truncatedListing` for a repository that is too large.
   */
  survey(
    project: Project,
    commit: string,
    environments: Config['environments'],
    signal?: AbortSignal,
  ): Promise<SurveyedProject>;
}

/** Whether a survey failed because GitHub cut off the list of files. A repetition ends the same way. */
export function truncatedListing(error: unknown): error is Error {
  return error instanceof Error && 'code' in error && error.code === 'truncated';
}

/**
 * The versions that changed definitions state now, read as in a survey. Only the
 * given contents are used. What cannot be read is left out.
 */
export type StatedVersions = (delta: Delta) => ToolNeed[];

/**
 * Creates a patch and proves that it turns the base into the changed files. The
 * message of a rejection says which limit the change exceeds.
 */
export type CreateDiff = (base: Files, delta: Delta, signal?: AbortSignal) => Promise<Diff>;
