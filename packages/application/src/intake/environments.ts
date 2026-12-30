import type { Backend, Config, Environment, Project } from '@sacty/contracts/config';
import type { Option } from '@sacty/contracts/job';
import type { ContextSnapshot, NewInput, Survey } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { incompatibility, matchEnvironment, pick } from '@sacty/domain/project';

import { ApplicationError, callPort, checkInput } from '../errors.js';
import type { Dependencies } from '../service.js';

/** A registered project together with the backend that a request selected. */
export interface Place {
  project: Project;
  backend_name: string;
  backend: Backend;
}

/** What one commit of a project can be worked on with. */
export interface Environments {
  survey: Survey;
  /** The environments that fit, in the order of the project. */
  options: Option[];
  /** The rules at the surveyed commit, for every option. */
  contexts: Record<string, ContextSnapshot>;
}

/**
 * Finds a registered entry that the project permits. The project can replace a
 * default that it does not permit, but never an explicit request.
 */
function select<T>(
  table: Readonly<Record<string, T>> | undefined,
  requested: string | undefined,
  fallback: string,
  permitted: readonly string[] | undefined,
): [name: string, entry: T] {
  const name = pick(requested, fallback, permitted);
  const entry = name === undefined ? undefined : lookup(table ?? {}, name);
  if (name === undefined || entry === undefined) throw new ApplicationError('scope');
  return [name, entry];
}

export function findProject({ projects }: Config, name: string): Project {
  const project = lookup(projects, name);
  if (project === undefined) throw new ApplicationError('scope');
  return project;
}

export function selectPlace(config: Config, input: Pick<NewInput, 'project' | 'backend'>): Place {
  const project = findProject(config, input.project);
  const { backends, defaults } = config;
  const [backend_name, backend] = select(backends, input.backend, defaults.backend, project.backends);
  return { project, backend_name, backend };
}

export function selectContext(
  { contexts, defaults }: Config,
  project: Project,
  requested: string | undefined,
  preferred: string = defaults.context,
): string {
  const [name] = select(contexts, requested, preferred, project.contexts);
  return name;
}

/**
 * Compares the current commit of a project with its environments. Everything
 * is read at this one commit, and nothing from the project is run.
 */
export async function findEnvironments(
  { sources, contexts }: Pick<Dependencies, 'sources' | 'contexts'>,
  config: Config,
  { project, backend, backend_name }: Place,
  input: Pick<NewInput, 'project' | 'context' | 'environment'>,
  signal?: AbortSignal,
): Promise<Environments> {
  const { environments = {} } = config;
  const commit = await callPort(() => sources.resolve(project, signal), signal);
  const surveyed = await callPort(() => sources.survey(project, commit, environments, signal), signal);
  const { report } = surveyed;
  const missing: Record<string, string[]> = { ...report.missing };

  const fitting: { name: string; environment: Environment; context: string }[] = [];
  for (const name of report.candidates ?? []) {
    if (input.environment !== undefined && input.environment !== name) continue;
    const environment = lookup(environments, name);
    if (environment === undefined) throw new ApplicationError('settings');
    const problem = incompatibility(backend, environment);
    if (problem === undefined) {
      const context = selectContext(config, project, input.context, environment.context);
      fitting.push({ name, environment, context });
    } else {
      missing[name] = [problem];
    }
  }

  // One call, so that all options rely on the same state of each repository.
  const names = [...new Set(fitting.map(({ context }) => context))];
  const selection = { project: input.project, commit };
  const snapshots = await callPort(() => contexts.load(config, names, selection, signal), signal);

  const options: Option[] = [];
  for (const { name, environment, context } of fitting) {
    const material = snapshots[context].stages.implement;
    const match = checkInput(() =>
      matchEnvironment(name, environment, context, material, (files) => surveyed.missing(files)),
    );
    if (match.option === undefined) missing[name] = match.missing;
    else options.push(match.option);
  }
  return {
    survey: { ...report, backend: backend_name, candidates: options.map(({ name }) => name), missing },
    options,
    contexts: Object.fromEntries(options.map(({ context }) => [context, snapshots[context]])),
  };
}
