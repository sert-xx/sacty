import type { Layer } from '@sacty/config/sacty-v1';
import { placeOf } from '@sacty/config/sacty-v1/layer';
import { manifestFile } from '@sacty/config/sacty-v1/manifest';
import type { ContextVersion } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';

import { readContent } from './contextlayers/content.js';
import type { LayerContent } from './contextlayers/content.js';
import { directoryOf, manifestError, readParent } from './contextlayers/parent.js';
import { GitSourceError } from './gitsource/error.js';
import type { GitSources } from './gitsource/session.js';
import type { GitOrigin, GitSource } from './gitsource/source.js';

/** Guidance in the format sacty-v1 at fixed versions, ready to be composed. */
export interface ContextLayers {
  /** From the outermost parent to the project. The built-in layer is not included. */
  layers: Layer[];
  /** In the same order. The digest of a version is the one of the entries of its layer. */
  versions: ContextVersion[];
  /**
   * Every repository URL and every directory of this host that was read. Compare
   * them with the current access, and never return them from an API.
   */
  origins: string[];
}

const maxLayers = 10;

/**
 * Reads the layer in a directory of an opened repository, and all that it
 * inherits from. Call it while the sources are open. Whatever is needed but
 * cannot be read stops with a GitSourceError or a LayerError, so that nothing
 * is missing without a notice.
 */
export async function readLayers(sources: GitSources, start: GitSource, path: string): Promise<ContextLayers> {
  const layers: Layer[] = [];
  const versions: ContextVersion[] = [];
  const origins = new Set<string>();
  const visited = new Set<string>();
  let source = start;
  let directory = directoryOf(path);
  for (;;) {
    // By commit, because a branch and the default can be two names of one version.
    visited.add(identify(source.origin, directory));
    const name = nameLayer(source.origin, directory, layers);
    const { entries, submodules } = await at(name, () => readContent(source, directory));
    const layer: Layer = { source: name, entries };
    layers.unshift(layer);
    versions.unshift(describeVersion(layer, source.origin, directory, submodules));
    origins.add(source.origin.kind === 'remote' ? source.origin.url.url : source.origin.path);
    for (const { url } of submodules) origins.add(url);

    const parent = readParent(layer, directory);
    if (parent === undefined) return { layers, versions, origins: [...origins] };
    if (layers.length === maxLayers) {
      throw manifestError(layer, `継承は ${maxLayers} 層までです。途中の層をまとめてください`);
    }
    const { repository, ref } = parent;
    if (repository !== undefined) {
      const child = source;
      source = await at(placeOf(layer, manifestFile), () => sources.open({ repository, ref }, child));
    }
    directory = parent.directory;
    if (visited.has(identify(source.origin, directory))) {
      throw manifestError(layer, '継承が循環しています。extends が、同じ層へ戻らないようにしてください');
    }
  }
}

function identify(origin: GitOrigin, directory: string): string {
  const repository = origin.kind === 'remote' ? origin.url.key : origin.path;
  const commit = origin.kind === 'directory' ? null : origin.commit;
  return JSON.stringify([repository, commit, directory]);
}

/** Unique among the layers. A place on this host is never part of it. */
function nameLayer(origin: GitOrigin, directory: string, others: readonly Layer[]): string {
  const repository = origin.kind === 'remote' ? origin.url.url : '手元の規約';
  const name = directory === '' ? repository : `${repository}//${directory}`;
  const taken = new Set(others.map(({ source }) => source));
  let unique = name;
  for (let count = 2; taken.has(unique); count++) unique = `${name} (${count})`;
  return unique;
}

function describeVersion(
  { source, entries }: Layer,
  origin: GitOrigin,
  directory: string,
  submodules: LayerContent['submodules'],
): ContextVersion {
  const version: ContextVersion = {
    name: source,
    origin: origin.kind === 'remote' ? 'git' : 'local',
    ref: '',
    commit: '',
    digest: digest(entries),
  };
  if (origin.kind === 'remote') version.url = origin.url.url;
  if (origin.kind !== 'directory') {
    version.ref = origin.ref ?? '';
    version.commit = origin.commit;
  }
  if (directory !== '') version.directory = directory;
  if (submodules.length > 0) version.submodules = submodules;
  return version;
}

/** Tells which layer a failure belongs to. */
async function at<T>(place: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (!(error instanceof GitSourceError)) throw error;
    throw new GitSourceError(error.code, place, error.message);
  }
}
