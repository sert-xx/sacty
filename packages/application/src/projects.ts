import type { Config, ContextVersion } from '@sacty/contracts/config';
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
import { recipientsOf } from '@sacty/domain/recipients';

import { ApplicationError, callPort } from './errors.js';
import { packBackends } from './pack.js';
import { permitsDrafts } from './permission.js';
import type { Projects, ResolvedProject } from './ports.js';

interface ProjectsPort {
  projects: Projects;
}

const messages = {
  context:
    'このプロジェクトの規約は、登録した Git の sacty.project.yaml で決まります。規約の指定を外してください',
  changed:
    'プロジェクトの定義か規約、または AI の送信先が、確認した後に更新されました。内容を確認し直してから依頼してください',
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
  const { definition, environments = {}, faults, github = {}, guidance, read_only = {}, warnings } = reading;
  const snapshot = guidance.fault === undefined ? guidance.snapshot : undefined;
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
        source: reading.fetched?.includes(target) ? 'github' : 'local',
        backends,
        environments: lookup(environments, target),
      },
    );
  });
  const recipients = recipientsOf(config);
  const preview = compact<ProjectPreview>({
    ...definition,
    preview: identify(definition, snapshot, recipients),
    recipients,
    faults: Object.keys(faults).length === 0 ? undefined : faults,
    read_only: Object.keys(read_only).length === 0 ? undefined : read_only,
    environments: Object.keys(environments).length === 0 ? undefined : environments,
    pr_first: drafts.length === 0 ? undefined : Object.fromEntries(drafts),
    context: snapshot && describe(snapshot),
    context_fault: guidance.fault,
  });
  return { preview, warnings: [...warnings, ...layerNotices(snapshot?.record, snapshot?.versions)] };
}

/**
 * The warnings about a whole layer instead of a file in it. Rules that somebody
 * relies on may be missing, so nobody should have to open the record to learn it.
 */
export function layerNotices(
  record: ContextRecord | undefined,
  versions: readonly ContextVersion[] = [],
): string[] {
  const layers = new Set(versions.map(({ name }) => name));
  const whole = (record?.warnings ?? []).filter(({ source }) => layers.has(source));
  return whole.map(({ message, source }) => `${source}: ${message}`);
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
  if (context !== undefined && context !== name) throw new ApplicationError('scope', messages.context);
  const mode = chooseMode(input.mode, Boolean(config.defaults.orchestrator));
  const request = { mode, target, issue, issue_url };
  const resolved = await callPort(() => projects.resolve(config, name, request, signal), signal);
  if (resolved.fault !== undefined) throw refusal(resolved.fault);
  const { definition, guidance } = resolved;
  if (preview !== undefined && preview !== identify(definition, guidance.snapshot, recipientsOf(config))) {
    throw new ApplicationError('conflict', messages.changed);
  }
  return resolved;
}

/** A repository that cannot be reached now may be used again without any correction. */
export function refusal({ code, message }: ProjectFault): ApplicationError {
  return new ApplicationError(code === 'unreachable' ? 'external' : 'scope', message);
}

/**
 * Changes with everything that the preview shows about the definition, the
 * guidance and who can receive the work. An unrelated commit of the same
 * repository does not change it.
 */
function identify(
  { digest: definition, url }: FixedDefinition,
  guidance: ContextSnapshot | undefined,
  recipients: readonly CatalogRecipient[],
): string {
  return digest({ url, definition, context: guidance?.digest, record: guidance?.record, recipients });
}

/** Leaves out the origins, which can name places that only the operator may see. */
function describe({ digest: identity, record, stages, versions = [] }: ContextSnapshot): ContextMaterial {
  return compact<ContextMaterial>({ digest: identity, stages, versions, record });
}
