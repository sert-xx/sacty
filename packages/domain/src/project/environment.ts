import type { Environment, Project } from '@sacty/contracts/config';
import type { Pinned, Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { touchesBiomeConfig } from '../job/result.js';
import { includes } from './compare.js';

/**
 * Adds the checks of an environment. The checks of the project keep their
 * positions, because the inspections refer to them by number.
 */
export function applyEnvironment<Target extends Pick<Project, 'checks'>>(
  project: Target,
  { checks: added = [] }: Pick<Environment, 'checks'>,
): Target {
  const checks = [...project.checks];
  for (const command of added) {
    if (!includes(checks, command)) checks.push(command);
  }
  return { ...project, checks };
}

/**
 * Whether the environment of a task still belongs to its base and its fixed
 * settings. Otherwise its image and its baseline say nothing about this task.
 */
export function matchesPreparation({ base, environment, input }: Task, pinned: Pinned): boolean {
  return (
    environment !== undefined &&
    pinned.environment !== undefined &&
    environment.survey.commit === base &&
    environment.name === input.environment &&
    environment.image === pinned.backend.image
  );
}

/**
 * The formatter for the next edit of a version. A version that changes the
 * rules of the formatter is left alone. Without a formatter, a worker must not
 * report any formatting.
 */
export function formatter({ environment }: Pinned, version: Delta): Environment['format'] {
  return touchesBiomeConfig(version) ? undefined : environment?.format;
}
