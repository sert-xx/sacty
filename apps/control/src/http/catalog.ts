import { profile } from '@sacty/config/load';
import type { Backend, Config, Project } from '@sacty/contracts/config';
import type { Catalog, CatalogBackend, CatalogProject } from '@sacty/contracts/task';

/**
 * The choices for a new request. Every field is copied by name, because the
 * settings also hold paths, commands, addresses and references to secrets.
 */
export function createCatalog(config: Config, manage: boolean): Catalog {
  const { backends = {}, contexts = {}, defaults, projects } = config;
  return {
    projects: mapValues(projects, (project) => describeProject(project, config)),
    backends: mapValues(backends, describeBackend),
    context: defaults.context,
    backend: defaults.backend,
    concurrency: defaults.concurrency,
    max_reworks: defaults.max_reworks,
    orchestrator: defaults.orchestrator ?? '',
    manage,
    git_profiles: manage ? names(contexts).filter((name) => profile(config, name).git.length > 0) : [],
  };
}

function describeProject(project: Project, { backends = {}, contexts = {} }: Config): CatalogProject {
  const { source = 'local' } = project;
  // Only a shared environment can fetch the source by itself.
  const usable = names(backends).filter((name) => source !== 'github' || backends[name].workspace === 'task');
  return {
    environments: project.environments ?? [],
    pages: names(project.pages ?? {}),
    source: source === 'local' ? '' : source,
    branch: project.branch,
    github: project.github ?? '',
    contexts: project.contexts?.length ? project.contexts : names(contexts),
    backends: project.backends?.length ? project.backends : usable,
    source_paths: project.source_paths ?? [],
    allowed_paths: project.allowed_paths ?? [],
    max_files: project.max_files,
    max_lines: project.max_lines,
  };
}

function describeBackend({ kind, image }: Backend): CatalogBackend {
  // These images answer with fixed examples instead of a model.
  return { kind, demo: image.includes('sacty-v2-demo') || image.includes('sacty-v2-contract') };
}

function names(table: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(table).sort();
}

function mapValues<T, Result>(
  table: Readonly<Record<string, T>>,
  describe: (value: T) => Result,
): Record<string, Result> {
  return Object.fromEntries(Object.entries(table).map(([name, value]) => [name, describe(value)]));
}
