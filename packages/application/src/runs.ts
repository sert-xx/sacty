import type { Backend, Config, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { FixedDefinition } from '@sacty/contracts/project';
import type { ContextSnapshot, NewInput, RunChoice, RunImage } from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';
import { incompatibility, labelImage, pick, resolveEnvironment } from '@sacty/domain/project';

import { ApplicationError } from './errors.js';
import { fetchProblem } from './intake/environments.js';
import { packBackends, packUnsupported } from './pack.js';
import type { ResolvedProject, TargetAccess } from './ports.js';

const outdated =
  '実行先、作業環境の候補、またはイメージが、確認した後に更新されました。内容を確認し直してから依頼してください';

/** What decides where work can run. The settings have registered every environment in it. */
interface Offer extends Pick<Project, 'backends' | 'environments' | 'source'> {
  /** The base environment that a definition names. Otherwise, the image of the backend is used. */
  base?: string;
  /** The only backends that can hold the files of the guidance, if that makes a difference. */
  able?: string[];
}

/** What was read from Git for a registered project. Without a snapshot, its guidance has an error. */
interface Defined {
  definition: FixedDefinition;
  access: TargetAccess;
  snapshot: ContextSnapshot | undefined;
}

/**
 * What a request can run in, by the name of each permitted backend. It follows
 * from the settings alone, so no repository and no registry is asked.
 */
export function describeRuns(config: Config, offer: Offer): Record<string, RunChoice> {
  const { backends = {} } = config;
  const names = offer.backends?.length ? offer.backends : Object.keys(backends).sort();
  return Object.fromEntries(
    names.flatMap((name): [string, RunChoice][] => {
      const backend = lookup(backends, name);
      return backend === undefined ? [] : [[name, describeRun(config, offer, name, backend)]];
    }),
  );
}

/** The same for one target of a registered project, or for its work without a target. */
export function describeTargetRuns(
  config: Config,
  { access: { environments = {}, local = [] }, definition, snapshot }: Defined,
  target: string | undefined,
): Record<string, RunChoice> {
  const offer: Offer = {
    source: 'notes',
    base: definition.definition.base_environment,
    able: snapshot && packBackends(config, snapshot.stages),
  };
  if (target !== undefined) {
    // The same as in the project that a request gets.
    offer.source = local.includes(target) ? 'local' : 'github';
    offer.environments = lookup(environments, target);
  }
  return describeRuns(config, offer);
}

/**
 * Compares the place of a request with the one that a person was shown. Without a
 * digest in the request, there is nothing to compare. A match permits nothing by
 * itself. The digest of the whole choice always counts as well as that of the
 * only image that the request can use.
 */
export function confirmRun(
  config: Config,
  { backend, environment, run: shown }: Pick<NewInput, 'backend' | 'environment' | 'run'>,
  project: Project,
  registered?: ResolvedProject,
): void {
  if (shown === undefined) return;
  const runs =
    registered === undefined
      ? describeRuns(config, project)
      : describeTargetRuns(
          config,
          {
            definition: registered.definition,
            access: registered.access ?? {},
            snapshot: registered.guidance.snapshot,
          },
          registered.target,
        );
  const name = pick(backend, config.defaults.backend, project.backends);
  const run = name === undefined ? undefined : lookup(runs, name);
  if (run !== undefined && run.problem === undefined) {
    // The project has candidates only if this request gets one of them.
    const selecting = (project.environments ?? []).length > 0;
    const selected = environment === undefined ? undefined : lookup(run.environments, environment);
    const only = selecting ? selected : run.base;
    if (shown === run.preview || shown === only?.preview) return;
  }
  throw new ApplicationError('conflict', outdated);
}

function describeRun(config: Config, offer: Offer, name: string, backend: Backend): RunChoice {
  const { able, base, environments: permitted = [] } = offer;
  const unpacked = able === undefined || able.includes(name) ? undefined : packUnsupported;
  const refused = fetchProblem({ project: offer, backend }) ?? unpacked;
  if (refused !== undefined) return { problem: refused };

  const place = { backend: name, kind: backend.kind };
  const environments: [string, RunImage][] = [];
  const missing: [string, string][] = [];
  for (const environment of permitted) {
    const resolved = resolveEnvironment(config, environment, name);
    if (resolved.environment === undefined) missing.push([environment, resolved.problem]);
    else environments.push([environment, describeImage({ ...place, environment }, resolved.environment.image)]);
  }
  const image = baseImage(config, base, name, backend);
  const shown = image === undefined ? undefined : describeImage(place, image);
  const covered = environments.map(([environment, { preview }]) => [environment, preview]);
  return compact<RunChoice>({
    preview: digest({ ...place, base: shown?.preview, environments: covered }),
    base: shown,
    environments: Object.fromEntries(environments),
    missing: missing.length === 0 ? undefined : Object.fromEntries(missing),
  });
}

/** Undefined if nobody can tell the content behind the name, or if the backend has no such image. */
function baseImage(
  config: Config,
  base: string | undefined,
  name: string,
  backend: Backend,
): string | undefined {
  if (base !== undefined) return resolveEnvironment(config, base, name).environment?.image;
  return incompatibility(backend, backend) === undefined ? backend.image : undefined;
}

/**
 * The value to confirm covers what is shown, with the whole digest of the
 * content. It leaves out the registry, because a digest of so few possible texts
 * could be used to guess it.
 */
function describeImage(place: Readonly<Record<string, string>>, image: string): RunImage {
  const label = labelImage(image);
  const preview = digest({ ...place, ...label });
  return compact<RunImage>({ ...label, digest: label.digest?.slice(0, 12), preview });
}
