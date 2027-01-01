import { githubSite } from '@sacty/contracts/github';
import { definitionFiles } from '@sacty/contracts/project';
import type { Pinned, Task } from '@sacty/contracts/task';

import { nameKey } from '../job/files.js';
import type { CurrentSettings } from './source.js';
import { fixedTarget } from './source.js';

type Origin = Pick<Task, 'definition' | 'input'>;

/**
 * The definition files that a change of a task would alter for a registered
 * project. A definition decides what later tasks may do, so it only changes with
 * the permission and the preview that belong to it, never as a part of other work.
 *
 * It counts who is registered now, under any name and any spelling of the URL.
 * In every other repository, and below the root, files with these names are
 * ordinary ones. The branch does not matter, because it can be merged later.
 */
export function definitionEdits(
  paths: readonly string[],
  task: Origin,
  pinned: Pinned,
  settings: CurrentSettings,
): string[] {
  const files = editedDefinitions(paths);
  return files.length > 0 && isRegistered(repositoryOf(task, pinned), settings) ? files : [];
}

/**
 * The registered repositories on GitHub, as owner/name in lower case, if a change
 * alters files that would be a definition there. Otherwise none, so that no other
 * change has to ask GitHub.
 *
 * GitHub leads a former name to the renamed or transferred repository, which no
 * two URLs show. Compare the present names before the change becomes a new draft.
 */
export function registeredOnGitHub(paths: readonly string[], { config, git }: CurrentSettings): string[] {
  if (editedDefinitions(paths).length === 0) return [];
  const names = Object.values(config.registrations ?? {}).map((url) => git?.onGitHub?.(url)?.toLowerCase());
  return [...new Set(names.filter((name) => name !== undefined))];
}

function editedDefinitions(paths: readonly string[]): string[] {
  // A directory in place of the file would make the definition unreadable as well.
  const roots = new Set(paths.map((path) => nameKey(path.split('/', 1)[0])));
  return Object.values(definitionFiles).filter((name) => roots.has(nameKey(name)));
}

/** The URL of the repository that receives the change. Undefined if nobody has stated one. */
function repositoryOf(task: Origin, pinned: Pinned): string | undefined {
  const { github } = pinned.project;
  return fixedTarget(task, pinned)?.repository ?? (github ? githubSite(github).url : undefined);
}

/** Without the rules, no two spellings can be told apart, so any registration counts. */
function isRegistered(repository: string | undefined, { config, git }: CurrentSettings): boolean {
  if (repository === undefined) return false;
  const name = git?.onGitHub?.(repository)?.toLowerCase();
  return Object.values(config.registrations ?? {}).some(
    (registered) =>
      git === undefined ||
      git.sameRepository(registered, repository) ||
      (name !== undefined && git.onGitHub?.(registered)?.toLowerCase() === name),
  );
}
