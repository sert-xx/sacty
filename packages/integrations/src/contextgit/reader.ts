import { posix } from 'node:path';

import {
  decisionProject,
  decodeText,
  layerIncludes,
  maxLayer,
  maxLayerFiles,
  maxText,
} from '@sacty/config/context';
import type { Profile } from '@sacty/config/load';
import type { ContextVersion, GitDocument, GitLayer } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';

import type { GitHubApi } from './api.js';
import { ContextGitError } from './error.js';
import { githubRepository } from './github.js';
import { localRepository } from './local.js';
import type { ContextRepository, TreeEntry } from './repository.js';

export interface ReadOptions {
  /** Only the decisions of this project are read. */
  project?: string | undefined;
  /** Accepts a writable layer without files. Without a project, reads all decisions. */
  editing?: boolean;
  signal?: AbortSignal | undefined;
}

/** The text of a profile at fixed commits. All lists have the order of its layers. */
export interface ContextSource {
  documents: GitDocument[];
  versions: ContextVersion[];
  /** The names of all decisions, including those of projects that were not read. */
  decisions: ReadonlySet<string>;
}

interface LayerContent {
  files: Readonly<Record<string, string>>;
  decisions: ReadonlySet<string>;
}

type Location = Pick<GitLayer, 'path' | 'github'>;

const timeoutMs = 85_000;

/**
 * Resolves every reference and reads every file once, so that all profiles of
 * one request see the same version. Use a new instance for each request.
 */
export class ContextReader {
  readonly #api: GitHubApi;
  readonly #commits = new Map<string, string>();
  readonly #contents = new Map<string, LayerContent>();

  constructor(api: GitHubApi) {
    this.#api = api;
  }

  /** Uses a commit that was already chosen for a branch. */
  pin(location: Location, branch: string, commit: string): void {
    this.#commits.set(keyOf(location, `refs/heads/${branch}`), commit);
  }

  async read({ git }: Profile, options: ReadOptions = {}): Promise<ContextSource> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
    const documents: GitDocument[] = [];
    let decisions: ReadonlySet<string> = new Set();
    for (const layer of git) {
      const { commit, content } = await this.#readLayer(layer, options, signal);
      const empty = Object.keys(content.files).length === 0 && content.decisions.size === 0;
      if (empty && !(options.editing && layer.write !== undefined)) {
        throw new Error(`${layer.name}: 対象の規約ファイルがありません`);
      }
      const files = { ...content.files };
      documents.push({ version: describe(layer, commit, files), files });
      if (layer.decisions) decisions = content.decisions;
    }
    return { documents, versions: documents.map(({ version }) => version), decisions };
  }

  async #readLayer(
    layer: GitLayer,
    options: ReadOptions,
    signal: AbortSignal,
  ): Promise<{ commit: string; content: LayerContent }> {
    const repository =
      layer.path === undefined ? githubRepository(this.#api, layer.github ?? '') : localRepository(layer.path);
    try {
      const reference = keyOf(layer, layer.ref);
      const commit = this.#commits.get(reference) ?? (await resolveCommit(repository, layer.ref, signal));
      this.#commits.set(reference, commit);

      const wanted = selectDecisions(options);
      const scope = layer.decisions ? [options.project ?? '', options.editing ?? false] : [];
      const key = keyOf(layer, commit, layer.directory ?? '', ...scope);
      const content = this.#contents.get(key) ?? (await readContent(repository, commit, layer, wanted, signal));
      this.#contents.set(key, content);
      return { commit, content };
    } catch {
      throw new ContextGitError('read', { place: layer.name });
    }
  }
}

function keyOf({ path = '', github = '' }: Location, ...parts: readonly (string | boolean)[]): string {
  return JSON.stringify([path, github.toLowerCase(), ...parts]);
}

async function resolveCommit(repository: ContextRepository, ref: string, signal: AbortSignal): Promise<string> {
  const commit = await repository.resolve(ref, signal);
  // The contract of a version has no room for the longer IDs of SHA-256.
  if (commit.length !== 40) throw new ContextGitError('read');
  return commit;
}

function selectDecisions({ project, editing }: ReadOptions): (owner: string) => boolean {
  if (project === undefined) return () => editing ?? false;
  return (owner) => owner === project;
}

async function readContent(
  repository: ContextRepository,
  commit: string,
  layer: GitLayer,
  wanted: (owner: string) => boolean,
  signal: AbortSignal,
): Promise<LayerContent> {
  const selected: TreeEntry[] = [];
  const decisions = new Set<string>();
  for (const entry of await repository.list(commit, layer.directory, signal)) {
    if (!layerIncludes(layer, entry.path)) continue;
    const owner = decisionProject(entry.path);
    if (owner !== undefined) decisions.add(posix.basename(entry.path, '.md'));
    if (owner === undefined || wanted(owner)) selected.push(entry);
  }
  // All limits are checked before the first content is read.
  const total = selected.reduce((sum, { size }) => sum + size, 0);
  if (!selected.every(readable) || selected.length > maxLayerFiles || total > maxLayer) {
    throw new ContextGitError('read');
  }
  const files: [string, string][] = [];
  for (const entry of selected) {
    const data = await repository.read(entry, signal);
    const text = data.length === entry.size ? decodeText(data) : undefined;
    if (text === undefined) throw new ContextGitError('read');
    files.push([entry.path, text]);
  }
  return { files: Object.fromEntries(files), decisions };
}

/** A link or an executable file is never followed or read. */
function readable({ mode, type, size }: TreeEntry): boolean {
  return mode === '100644' && type === 'blob' && size >= 1 && size <= maxText;
}

function describe(layer: GitLayer, commit: string, files: Record<string, string>): ContextVersion {
  const { name, ref, github, directory, stage, decisions } = layer;
  const version: ContextVersion = { name, ref, commit, digest: digest(files) };
  if (github !== undefined) version.github = github;
  if (directory !== undefined) version.directory = directory;
  if (stage !== undefined) version.stage = stage;
  if (decisions) version.decisions = true;
  return version;
}
