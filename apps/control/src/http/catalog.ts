import { serviceChoices, ticketSites } from '@sacty/domain/services';
import { permitsDrafts } from '@sacty/application/permission';
import { identifyDirect } from '@sacty/application/projects';
import { describeRuns } from '@sacty/application/runs';
import { profile } from '@sacty/config/load';
import type { Backend, Config, Project } from '@sacty/contracts/config';
import type {
  Catalog,
  CatalogBackend,
  CatalogProject,
  ProjectCheck,
  RegisteredProject,
} from '@sacty/contracts/task';
import { demoImage, type GitRules, resolveEnvironment } from '@sacty/domain/project';
import { featureNames, gitFeatures } from '@sacty/domain/project/features';
import { recipientsOf } from '@sacty/domain/recipients';

/** What is known about registered projects besides their URL. */
export interface Known {
  git?: Pick<GitRules, 'permission'>;
  checks?: ReadonlyMap<string, ProjectCheck>;
}

const forbidden =
  '登録した Git の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください';

/**
 * The choices for a new request. Every field is copied by name, because the
 * settings also hold paths, commands, addresses and references to secrets.
 */
export function createCatalog(config: Config, manage: boolean, known: Known = {}): Catalog {
  const { backends = {}, contexts = {}, defaults, projects } = config;
  const registered = describeRegistrations(config, known);
  const services = serviceChoices(config);
  const ticket_sites = ticketSites(config);
  return {
    ...(Object.keys(config.operations ?? {}).length > 0 && { has_operations: true as const }),
    ...(ticket_sites.length && { ticket_sites }),
    ...(services.length && { services }),
    projects: mapValues(projects, (project, name) => describeProject(name, project, config)),
    ...(names(registered).length > 0 && { registered }),
    backends: mapValues(backends, (backend, name) => describeBackend(name, backend, config)),
    recipients: recipientsOf(config),
    context: defaults.context,
    backend: defaults.backend,
    concurrency: defaults.concurrency,
    max_reworks: defaults.max_reworks,
    orchestrator: defaults.orchestrator ?? '',
    manage,
    git_profiles: manage ? names(contexts).filter((name) => profile(config, name).git.length > 0) : [],
  };
}

/** What is known without Git, so that a slow repository never delays the list. */
function describeRegistrations(config: Config, { checks, git }: Known): Record<string, RegisteredProject> {
  const { registration_faults: faults = {}, registrations = {} } = config;
  const usable = Object.entries(registrations).map(([name, url]): [string, RegisteredProject] => {
    const project: RegisteredProject = { url };
    const pages = names(gitFeatures(config, name, url)?.pages ?? {});
    if (pages.length) project.pages = pages;
    const checked = checks?.get(name);
    if (git?.permission(url, url) === 'denied') project.fault = { code: 'forbidden', message: forbidden };
    if (checked !== undefined) project.checked = checked;
    return [name, project];
  });
  return { ...Object.fromEntries(usable), ...mapValues(faults, (fault) => ({ fault })) };
}

function describeProject(name: string, project: Project, config: Config): CatalogProject {
  const { backends = {}, contexts = {} } = config;
  const { source = 'local' } = project;
  // Only a shared environment can fetch the source by itself.
  const usable = names(backends).filter((key) => source !== 'github' || backends[key].workspace === 'task');
  // The same rule as for a new request.
  const drafts = permitsDrafts({ config }, project);
  return {
    preview: identifyDirect(config, name, project),
    environments: project.environments ?? [],
    pages: names(project.pages ?? {}),
    ...((project.inspections?.length || project.comparison || project.carry_corrections) && {
      features: featureNames(project),
    }),
    source: source === 'local' ? '' : source,
    branch: project.branch,
    github: project.github ?? '',
    ...(drafts && { pr_first: true as const }),
    contexts: project.contexts?.length ? project.contexts : names(contexts),
    backends: project.backends?.length ? project.backends : usable,
    runs: describeRuns(config, project),
    source_paths: project.source_paths ?? [],
    allowed_paths: project.allowed_paths ?? [],
    max_files: project.max_files,
    max_lines: project.max_lines,
  };
}

function describeBackend(name: string, { kind, image }: Backend, config: Config): CatalogBackend {
  const simulated = names(config.environments ?? {}).filter((environment) => {
    const resolved = resolveEnvironment(config, environment, name).environment;
    return resolved !== undefined && demoImage(resolved.image);
  });
  return { kind, demo: demoImage(image), ...(simulated.length > 0 && { demo_environments: simulated }) };
}

function names(table: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(table).sort();
}

function mapValues<T, Result>(
  table: Readonly<Record<string, T>>,
  describe: (value: T, name: string) => Result,
): Record<string, Result> {
  return Object.fromEntries(Object.entries(table).map(([name, value]) => [name, describe(value, name)]));
}
