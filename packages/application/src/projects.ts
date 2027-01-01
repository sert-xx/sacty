import type { Config, ContextVersion, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { FixedDefinition, ProjectFault } from '@sacty/contracts/project';
import type {
  CatalogRecipient,
  ContextMaterial,
  ContextRecord,
  ContextSnapshot,
  NewInput,
  ProjectPreview,
} from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { chooseMode } from '@sacty/domain/intake';
import { lookup } from '@sacty/domain/policy/shape';
import { featureNames, gitFeatures, targetOptions } from '@sacty/domain/project/features';
import { recipientsOf } from '@sacty/domain/recipients';

import { ApplicationError, callPort } from './errors.js';
import { packBackends } from './pack.js';
import { permitsDrafts } from './permission.js';
import type { ProjectReading, Projects, ResolvedProject, TargetAccess } from './ports.js';
import { describeTargetRuns } from './runs.js';

interface ProjectsPort {
  projects: Projects;
}

/** Where the code of each target is read, and where its changes go by themselves. */
type Routes = Pick<ProjectPreview, 'local' | 'pr_first' | 'enterprise'>;

const messages = {
  context:
    'このプロジェクトの規約は、登録した Git の sacty.project.yaml で決まります。規約の指定を外してください',
  replaced:
    'このプロジェクトの規約は、登録した Git の sacty.project.yaml で決まります。プロジェクトの内容を確認し直し、規約の指定を外してから依頼してください',
  changed:
    'プロジェクトの定義か規約、コードを読む場所、ドラフト PR の自動作成、または AI の送信先が、確認した後に更新されました。内容を確認し直してから依頼してください',
  settings:
    'プロジェクトのコードを読む場所、扱う範囲、または PR の作成先が、確認した後に更新されました。内容を確認し直してから依頼してください',
} as const;

/**
 * Whether the name belongs to a project that Git defines. A registration with an
 * error counts as well, so that no other project is used in its place.
 */
export function isRegistered(config: Config, name: string): boolean {
  const { registrations = {}, registration_faults: faults = {} } = config;
  return Object.hasOwn(registrations, name) || Object.hasOwn(faults, name);
}

/** Shows what a new request would use now. Nothing is stored. */
export async function previewProject(
  { projects }: ProjectsPort,
  config: Config,
  name: string,
  signal?: AbortSignal,
): Promise<{ preview: ProjectPreview; warnings: string[] }> {
  const reading = await callPort(() => projects.read(config, name, signal), signal);
  if (reading.fault !== undefined) throw refusal(reading.fault);
  const { definition, environments = {}, faults, guidance, read_only = {}, warnings } = reading;
  const snapshot = guidance.fault === undefined ? guidance.snapshot : undefined;
  const routes = routesOf(config, reading, snapshot);
  const recipients = recipientsOf(config);
  const { features, pages, proof } = capabilities(config, name, definition);
  const enabled = Object.entries(features).filter(
    ([target]) => !Object.hasOwn(faults, target) && !Object.hasOwn(read_only, target),
  );
  const preview = compact<ProjectPreview>({
    features: enabled.length ? Object.fromEntries(enabled) : undefined,
    pages: pages.length ? pages : undefined,
    ...definition,
    ...routes,
    preview: identify(definition, snapshot, recipients, routes, proof),
    recipients,
    faults: Object.keys(faults).length === 0 ? undefined : faults,
    read_only: Object.keys(read_only).length === 0 ? undefined : read_only,
    environments: Object.keys(environments).length === 0 ? undefined : environments,
    ...runsOf(config, reading, snapshot),
    context: snapshot && describe(snapshot),
    context_fault: guidance.fault,
  });
  return { preview, warnings: [...layerNotices(snapshot?.record, snapshot?.versions), ...warnings] };
}

/** Has digests of its own, so that another image does not ask again about the whole project. */
function runsOf(
  config: Config,
  reading: ProjectReading,
  snapshot: ContextSnapshot | undefined,
): Pick<ProjectPreview, 'runs' | 'target_runs'> {
  const { definition, faults } = reading;
  const defined = { definition, access: reading, snapshot };
  const targets = Object.keys(definition.definition.targets).filter((name) => !Object.hasOwn(faults, name));
  return {
    runs: describeTargetRuns(config, defined, undefined),
    target_runs:
      targets.length === 0
        ? undefined
        : Object.fromEntries(targets.map((name) => [name, describeTargetRuns(config, defined, name)])),
  };
}

/** Follows from the settings of the operator, so a change of it leaves the definition as it was. */
function routesOf(
  config: Config,
  { environments = {}, fetched = [], github = {}, local = [] }: TargetAccess,
  snapshot: ContextSnapshot | undefined,
): Routes {
  // The other backends refuse every request with this guidance.
  const backends = snapshot && packBackends(config, snapshot.stages);
  const drafts = Object.entries(github).filter(([target, repository]) => {
    // Without a backend that accepts a request, nothing can become a draft. For the
    // permission, an empty list would mean all of them.
    if (backends?.length === 0) return false;
    return permitsDrafts(
      { config },
      {
        github: repository,
        // The same as in the project that a request gets.
        source: fetched.includes(target) ? 'github' : 'local',
        backends,
        environments: lookup(environments, target),
      },
    );
  });
  const enterprise = Object.entries(github).filter(([, repo]) => repo.split('/').length === 3);
  return compact<Routes>({
    enterprise: enterprise.length ? Object.fromEntries(enterprise) : undefined,
    local: local.length === 0 ? undefined : local,
    pr_first: drafts.length === 0 ? undefined : Object.fromEntries(drafts),
  });
}

/**
 * Guidance that may be missing or inapplicable. Show one early warning even if
 * many rule files would be hidden behind the same disclosure.
 */
export function layerNotices(
  record: ContextRecord | undefined,
  versions: readonly ContextVersion[] = [],
  hadCommandRules = false,
): string[] {
  const layers = new Set(versions.map(({ name }) => name));
  const warnings = record?.warnings ?? [];
  const notices = warnings
    .filter(({ source, code }) => !code && layers.has(source))
    .map(({ message, source }) => `${source}: ${message}`);
  if (hadCommandRules || warnings.some(({ code }) => code === 'codex_commands_ignored')) {
    notices.unshift('Sacty は Codex のコマンド禁止を適用しません。必要な制限は実行環境で設定してください');
  }
  return notices;
}

/**
 * Reads the project of a new request and decides what the request works on. Look
 * for a repeated request before, because that one must not depend on Git.
 */
export async function openProject(
  { projects }: ProjectsPort,
  config: Config,
  input: NewInput,
  signal?: AbortSignal,
): Promise<ResolvedProject> {
  const { context, issue, issue_url, preview, project: name, target } = input;
  // A request that follows from an earlier task repeats the name that was stored.
  if (context !== undefined && context !== name) {
    // Whoever has confirmed something may have seen a project of the settings with this name.
    if (preview !== undefined) throw new ApplicationError('conflict', messages.replaced);
    throw new ApplicationError('scope', messages.context);
  }
  const mode = chooseMode(input.mode, Boolean(config.defaults.orchestrator));
  const request = { mode, target, issue, issue_url };
  const resolved = await callPort(() => projects.resolve(config, name, request, signal), signal);
  if (resolved.fault !== undefined) throw refusal(resolved.fault);
  if (preview === undefined) return resolved;
  const { access = {}, definition, guidance } = resolved;
  const { snapshot } = guidance;
  const routes = routesOf(config, access, snapshot);
  if (
    preview !==
    identify(definition, snapshot, recipientsOf(config), routes, capabilities(config, name, definition).proof)
  ) {
    throw new ApplicationError('conflict', messages.changed);
  }
  return resolved;
}

/**
 * The digest that the catalog shows for a project of the settings. It covers where
 * the code is read, which parts may be read and changed, and where a change goes by
 * itself. A choice that a request states is refused on its own if it is not permitted
 * any more. Nor does it cover the path of a local repository: a digest of so few
 * possible texts could be used to guess it.
 */
export function identifyDirect(config: Config, name: string, project: Project): string {
  const { allowed_paths, branch, github, max_files, max_lines, source = 'local', source_paths } = project;
  const pr_first = permitsDrafts({ config }, project);
  return digest({
    project: name,
    source,
    github,
    branch,
    source_paths,
    allowed_paths,
    max_files,
    max_lines,
    pr_first,
  });
}

/** Without a digest in the request, there is nothing to compare. A match permits nothing by itself. */
export function confirmDirect(
  config: Config,
  { preview, project: name }: Pick<NewInput, 'preview' | 'project'>,
  project: Project,
): void {
  if (preview === undefined || preview === identifyDirect(config, name, project)) return;
  throw new ApplicationError('conflict', messages.settings);
}

/** A repository that cannot be reached now may be used again without any correction. */
export function refusal({ code, message }: ProjectFault): ApplicationError {
  return new ApplicationError(code === 'unreachable' ? 'external' : 'scope', message);
}

/**
 * Changes with everything that the preview shows about the definition, the
 * guidance, who can receive the work, where the code is read and where a change goes
 * by itself. An unrelated commit of the same repository does not change it.
 */
function capabilities(config: Config, name: string, { url, definition }: FixedDefinition) {
  const grant = gitFeatures(config, name, url);
  const pages = (definition.pages ?? []).filter((page) => Object.hasOwn(grant?.pages ?? {}, page));
  const enabled = Object.entries(definition.targets).filter(([, target]) => target.features);
  const options = enabled.map(([key, target]) => [key, targetOptions(config, name, url, target)] as const);
  const features = Object.fromEntries(
    options.flatMap(([key, value]) =>
      value.options ? [[key, featureNames({ ...value.options, carry_corrections: true })]] : [],
    ),
  );
  // Never include the destination credentials. A page write has a separate preview for the exact destination.
  const proof = options.length || pages.length ? digest({ pages, options }) : undefined;
  return { features, pages, proof };
}

function identify(
  { digest: definition, url }: FixedDefinition,
  guidance: ContextSnapshot | undefined,
  recipients: readonly CatalogRecipient[],
  { local, pr_first }: Routes,
  proof?: string,
): string {
  const { digest: context, record } = guidance ?? {};
  return digest({ url, definition, context, record, recipients, local, pr_first, proof });
}

/** Leaves out the origins, which can name places that only the operator may see. */
function describe({ digest: identity, record, stages, versions = [] }: ContextSnapshot): ContextMaterial {
  return compact<ContextMaterial>({ digest: identity, stages, versions, record });
}
