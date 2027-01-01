import type { Config, Project } from '@sacty/contracts/config';
import type { DefinitionVersion, ProjectFaultCode, TargetDefinition } from '@sacty/contracts/project';
import type { Pinned, PinnedProject, Task } from '@sacty/contracts/task';

import { lookup } from '../policy/shape.js';
import { same } from './compare.js';
import { retainedChecks } from './features.js';
import { readable } from './scope.js';

/**
 * Granted includes the credentials of the operator. Anonymous only permits to
 * read guidance without them, and never permits code.
 */
export type RepositoryPermission = 'granted' | 'anonymous' | 'denied';

/**
 * What the operator permits of Git and of this host. The shared Git URL reader keeps
 * connections and later confirmations on the same definition of a repository.
 */
export interface GitRules {
  /** Whether two URLs count as one for a permission. Different ones can still lead to one repository. */
  sameRepository(a: string, b: string): boolean;
  /**
   * The repository on GitHub that a URL leads to, as owner/name, also through
   * another host of GitHub. Only use it to refuse something. If the rules leave
   * it out, `sameRepository` alone decides.
   */
  onGitHub?(repository: string): string | undefined;
  /** Without the URL of a registration, only an explicit list can permit a repository. */
  permission(repository: string, registered?: string): RepositoryPermission;
  /** Expects the real path, as it was recorded when the directory was read. */
  permitsDirectory(path: string): boolean;
  /**
   * Whether the directory is the local copy that the operator assigns to the
   * repository now. That is a place and no permission, so ask for both.
   */
  assignsCheckout(repository: string, path: string): boolean;
}

/** The settings in force. Without the rules, nothing that depends on them is permitted. */
export interface CurrentSettings {
  config: Config;
  git?: GitRules;
}

/**
 * Why a task may not go on. A project of the settings file only knows the first
 * reason. An unreachable Git is not among them, because it withdraws nothing.
 */
export type Withdrawal = 'revoked' | Extract<ProjectFaultCode, 'unregistered' | 'moved' | 'forbidden'>;

type Named = Pick<Config, 'projects' | 'registrations' | 'registration_faults'>;
type Origin = Pick<Task, 'definition' | 'input'>;

/**
 * The project that the settings file describes itself. A name that is also
 * registered with a URL stands for neither, so that no work changes its place.
 */
export function settingsProject(config: Named, name: string): Project | undefined {
  const { projects, registrations = {}, registration_faults: faults = {} } = config;
  if (Object.hasOwn(registrations, name) || Object.hasOwn(faults, name)) return undefined;
  return lookup(projects, name);
}

/** The URL behind a registered name, under the same condition. */
export function registeredUrl(config: Named, name: string): string | undefined {
  const { projects, registrations = {}, registration_faults: faults = {} } = config;
  if (Object.hasOwn(projects, name) || Object.hasOwn(faults, name)) return undefined;
  return lookup(registrations, name);
}

/** The repository that a registered task works on. It comes from the fixed definition, not from Git. */
export function fixedTarget({ input }: Origin, { definition }: Pinned): TargetDefinition | undefined {
  if (definition === undefined || input.target === undefined) return undefined;
  return lookup(definition.definition.targets, input.target);
}

/**
 * Whether everything that a task was read from is still permitted. It covers
 * the result of an earlier task as well as the next step of an accepted one.
 * The fixed definition tells what was selected, and only the settings permit it.
 *
 * Nothing connects here, so an anonymous permission does not prove that a
 * repository is public. It only counts for guidance that was read that way.
 */
export function sourceWithdrawal(
  task: Origin,
  pinned: Pinned,
  { config, git }: CurrentSettings,
): Withdrawal | undefined {
  const { definition, input } = task;
  const { context_origins: origins = [], definition: fixed, project } = pinned;
  if (definition === undefined && fixed === undefined) {
    const now = settingsProject(config, input.project);
    const stands = now !== undefined && readable(project, now) && permitsAll(origins, git);
    return stands ? undefined : 'revoked';
  }

  const registered = registeredUrl(config, input.project);
  if (registered === undefined) return 'unregistered';
  if (definition === undefined || fixed === undefined || git === undefined) return 'forbidden';
  // They are stored apart, and only together they tell what was accepted.
  if (!same(versionOf(definition), versionOf(fixed))) return 'forbidden';
  if (!git.sameRepository(registered, fixed.url)) return 'moved';

  const target = fixedTarget(task, pinned);
  if (input.target !== undefined && target === undefined) return 'forbidden';
  const { repo } = fixed.definition.context;
  const granted = [fixed.url, target?.repository].filter((origin) => origin !== undefined);
  // The origins tell what was read. The operator can have replaced what the definition
  // names, so that only counts if there is no such record.
  const guidance = origins.length > 0 || repo === undefined ? origins : [repo];
  const stands =
    permitsAll(granted, git, registered) &&
    permitsAll(guidance, git, registered, pinned.context_anonymous === true);
  return stands ? undefined : 'forbidden';
}

/**
 * The project of a task under the settings in force, before any environment.
 * Undefined if its source was withdrawn or its local copy is no longer the
 * assigned one. The definition of a registered project only names checks. None of
 * them applies until an environment offers it.
 */
export function currentProject(
  task: Origin,
  pinned: Pinned,
  settings: CurrentSettings,
): PinnedProject | undefined {
  if (sourceWithdrawal(task, pinned, settings) !== undefined) return undefined;
  if (pinned.definition !== undefined) {
    if (!keepsPlace(task, pinned, settings.git)) return undefined;
    const target = fixedTarget(task, pinned);
    // A question only uses its base image, never a development profile.
    if (!target?.features || !pinned.environment) return { ...pinned.project, checks: [] };
    const checks = retainedChecks(
      settings.config,
      task.input.project,
      pinned.definition.url,
      target,
      pinned.project,
    );
    return checks ? { ...pinned.project, checks } : undefined;
  }
  const project = settingsProject(settings.config, task.input.project);
  return project && { ...project, pages: undefined };
}

/**
 * Whether the work of a registered project still belongs where it was accepted.
 * Another copy can hold other code, so the work never moves there or to GitHub by
 * itself. Code from GitHub does not depend on a copy that is assigned later. An
 * earlier result does not either, because its repository has to be permitted.
 */
function keepsPlace(task: Origin, pinned: Pinned, git: GitRules | undefined): boolean {
  const { path, source = 'local' } = pinned.project;
  if (source !== 'local') return true;
  const target = fixedTarget(task, pinned);
  return target !== undefined && git?.assignsCheckout(target.repository, path) === true;
}

function permitsAll(
  origins: readonly string[],
  git: GitRules | undefined,
  registered?: string,
  anonymous = false,
): boolean {
  return origins.every((origin) => {
    if (git === undefined) return false;
    if (origin.startsWith('/')) return git.permitsDirectory(origin);
    const permission = git.permission(origin, registered);
    return permission === 'granted' || (anonymous && permission === 'anonymous');
  });
}

/** The fixed version also holds the content. */
function versionOf({ url, commit, digest }: DefinitionVersion): DefinitionVersion {
  return { url, commit, digest };
}
