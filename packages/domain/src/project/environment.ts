import type { Backend, Config, Environment, Project } from '@sacty/contracts/config';
import { defaultBaseEnvironment } from '@sacty/contracts/project';
import type { Pinned, Task } from '@sacty/contracts/task';
import type { Delta } from '@sacty/contracts/worktree';

import { touchesBiomeConfig } from '../job/result.js';
import { lookup } from '../policy/shape.js';
import { includes, same } from './compare.js';
import { incompatibility } from './image.js';

/** An environment as one backend uses it, or the reason why this backend cannot. */
export type ResolvedEnvironment =
  { environment: Environment; problem?: never } | { environment?: never; problem: string };

/**
 * The only way from the name of an environment to its settings. The result has
 * the image for this backend and none for another one. The name can come from
 * Git, so an unknown one counts against this environment and is never an error.
 */
export function resolveEnvironment(
  { backends = {}, environments = {} }: Pick<Config, 'backends' | 'environments'>,
  name: string,
  backendName: string,
): ResolvedEnvironment {
  const backend = lookup(backends, backendName);
  if (backend === undefined) return { problem: '実行先が運用設定の backends に登録されていません' };
  const registered = lookup(environments, name) ?? baseEnvironment(name, backend);
  if (registered === undefined) return { problem: '運用設定の environments に登録されていません' };

  const { images = {}, ...settings } = registered;
  const image = lookup(images, backendName) ?? settings.image;
  if (image === '') return { problem: `実行先 ${backendName} 用のイメージが登録されていません` };
  const problem = incompatibility(backend, { image });
  return problem === undefined ? { environment: { ...settings, image } } : { problem };
}

/** Every backend has a base environment, even if nobody has registered one. */
function baseEnvironment(name: string, { image }: Backend): Environment | undefined {
  return name === defaultBaseEnvironment ? { image } : undefined;
}

/** Only an environment that lasts for the whole task can keep the files of packed skills. */
export function holdsPack({ workspace }: Pick<Backend, 'workspace'>): boolean {
  return workspace === 'task';
}

/**
 * Whether the settings in force still register what a task has fixed. Both have
 * to be resolved for the backend of the task. A description, a statement about
 * tools or another check to select from changes nothing that the task relies on.
 * The caller has to confirm the checks that the task has selected.
 */
export function sameEnvironment(now: Environment, fixed: Environment): boolean {
  const binding = (environment: Environment): Environment => ({
    ...environment,
    description: undefined,
    tools: undefined,
    selectable_checks: undefined,
  });
  return same(binding(now), binding(fixed));
}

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
