import { posix } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { Config, Context, GitLayer, References } from '@sacty/contracts/config';
import type { Stage } from '@sacty/contracts/policy';
import { excluded, safePath } from '@sacty/system/worktree';
import { lookup } from '@sacty/system/worktree/files';

import { each } from './decode.js';
import { resolvePath, sameTarget, validBranch, validRepository } from './location.js';

/** The stages that can have rules of their own. A review also covers the observations. */
export const contextStages = [
  'respond',
  'plan',
  'implement',
  'review',
  'decide',
] as const satisfies readonly Stage[];

/** A context together with everything that it inherits. */
export interface Profile {
  git: GitLayer[];
  layers: string[];
  stages: Partial<Record<Stage, string[]>>;
  allow: Required<References>;
}

const commitPattern = /^[a-f0-9]{40}$/;
const branchPrefix = 'refs/heads/';
const tagPrefix = 'refs/tags/';
const maxDirectories = 12;
const maxLayers = 24;

/** The branch that a layer follows, or an empty string for a tag or a commit. */
export function layerBranch({ ref }: Pick<GitLayer, 'ref'>): string {
  return ref.startsWith(branchPrefix) ? ref.slice(branchPrefix.length) : '';
}

/** Keeps the first position of every name. */
export function mergeReferences(first: References, second: References): Required<References> {
  const join = (a: readonly string[] = [], b: readonly string[] = []): string[] => [...new Set([...a, ...b])];
  return {
    mcp: join(first.mcp, second.mcp),
    services: join(first.services, second.services),
    environments: join(first.environments, second.environments),
  };
}

/** Flattens the inherited contexts once each, in the order of their declaration. */
export function profile(config: Pick<Config, 'contexts'>, name: string): Profile {
  const contexts = config.contexts ?? {};
  const active = new Set<string>();
  const done = new Set<string>();
  const result: Profile = { git: [], layers: [], stages: {}, allow: mergeReferences({}, {}) };

  const add = (current: string): void => {
    const context = lookup(contexts, current);
    if (context === undefined || active.has(current) || active.size > maxLayers) {
      throw new Error('規約の継承先が未登録か、循環しています');
    }
    if (done.has(current)) return;
    active.add(current);
    for (const parent of context.extends ?? []) add(parent);
    active.delete(current);
    done.add(current);
    append(result, context);
  };
  add(name);

  if (result.git.length + result.layers.length > maxLayers) {
    throw new Error('継承した層の数を確認してください');
  }
  checkLayers(result.git);
  return result;
}

// Composition applies local layers, then Git, then the local layers of a stage.
// An inheritance in any other order would silently override the wrong text.
function append(result: Profile, { git = [], layers = [], stages = {}, allow = {} }: Context): void {
  const late = result.git.length > 0 && layers.length > 0;
  if (late || (Object.keys(result.stages).length > 0 && git.length > 0)) {
    throw new Error('継承順と合成順が一致しません。ローカル共通層、Git、ローカル工程層の順で指定してください');
  }
  result.git.push(...git);
  result.layers.push(...layers);
  for (const stage of contextStages) {
    const directories = stages[stage];
    if (directories !== undefined) result.stages[stage] = [...(result.stages[stage] ?? []), ...directories];
  }
  result.allow = mergeReferences(result.allow, allow);
}

function checkLayers(layers: readonly GitLayer[]): void {
  if (new Set(layers.map(({ name }) => name)).size !== layers.length) {
    throw new Error('規約の層の名前が重複しています');
  }
  const [first, second] = layers.filter(({ decisions }) => decisions);
  if (first !== undefined && second !== undefined) {
    throw new Error(`決定を読む Git の層は1つにしてください（${first.name} と ${second.name}）`);
  }
}

/** Checks all contexts together, because they can inherit and share repositories. */
export function resolveContexts(
  written: Readonly<Record<string, Context>>,
  baseDir: string,
): Record<string, Context> {
  if (Object.keys(written).length === 0) return { default: {} };
  const contexts = each('contexts', written, (context) => resolveContext(context, baseDir));
  // Flattening each one finds a cycle or a conflict before a task selects it.
  each('contexts', contexts, (_, name) => profile({ contexts }, name));
  validateDecisionRoots(Object.values(contexts).flatMap(({ git = [] }) => git));
  return contexts;
}

function resolveContext(context: Context, baseDir: string): Context {
  const { git, layers, stages, allow = {} } = context;
  const names = Object.values(mergeReferences(allow, {})).flat();
  if (!names.every((name) => namePattern.test(name))) throw new Error('許可する参照名を確認してください');
  const resolved: Context = { ...context };
  if (git !== undefined) resolved.git = git.map((layer) => resolveLayer(layer, baseDir));
  if (layers !== undefined) resolved.layers = resolveDirectories(layers, baseDir);
  if (stages !== undefined) {
    resolved.stages = {};
    for (const stage of contextStages) {
      const directories = stages[stage];
      if (directories !== undefined) resolved.stages[stage] = resolveDirectories(directories, baseDir);
    }
  }
  return resolved;
}

function resolveDirectories(directories: readonly string[], baseDir: string): string[] {
  if (directories.length > maxDirectories) throw new Error('規約の層が多すぎます');
  if (directories.some((directory) => directory === '' || excluded(directory))) {
    throw new Error('規約のパスが不正です');
  }
  return directories.map((directory) => resolvePath(baseDir, directory));
}

function resolveLayer(fields: GitLayer, baseDir: string): GitLayer {
  const layer: GitLayer = { ...fields, ref: resolveRef(fields.ref) };
  if (!namePattern.test(layer.name) || (layer.path === undefined) === (layer.github === undefined)) {
    throw new Error('規約の層の名前と、path または github のどちらか一方の取得元を指定してください');
  }
  if (layer.path !== undefined) {
    layer.path = resolvePath(baseDir, layer.path);
    if (excluded(layer.path)) throw new Error('規約のリポジトリの場所が不正です');
  } else if (!validRepository(layer.github ?? '')) {
    throw new Error('規約の GitHub 取得元を確認してください');
  }
  if (layer.directory === '.') delete layer.directory;
  if (layer.directory !== undefined && !safePath(layer.directory)) {
    throw new Error('規約のサブディレクトリを確認してください');
  }
  if (layer.write !== undefined) {
    const proposal = layer.write === 'pull_request';
    if (layerBranch(layer) === '' || (proposal && layer.github === undefined)) {
      throw new Error('編集にはブランチと direct または GitHub の pull_request を指定してください');
    }
  }
  return layer;
}

/** The full form of a reference. A short name is a branch, never a tag. */
function resolveRef(ref: string): string {
  if (ref === '') return `${branchPrefix}main`;
  if (commitPattern.test(ref)) return ref;
  const full = ref.startsWith('refs/') ? ref : branchPrefix + ref;
  const prefix = full.startsWith(tagPrefix) ? tagPrefix : branchPrefix;
  if (!full.startsWith(prefix) || !validBranch(full.slice(prefix.length))) {
    throw new Error('規約のブランチ、タグまたはコミットを確認してください');
  }
  return full;
}

/**
 * A second layer inside a directory of decisions would turn the notes of one
 * project into common rules. This covers all contexts, even unrelated ones.
 */
function validateDecisionRoots(layers: readonly GitLayer[]): void {
  for (const owner of layers.filter(({ decisions }) => decisions)) {
    const root = posix.join(owner.directory ?? '', 'decisions');
    const alias = layers.find(
      (layer) => `${layer.directory ?? ''}/`.startsWith(`${root}/`) && sameTarget(owner, layer),
    );
    if (alias !== undefined) {
      throw new Error(`層 ${alias.name} でプロジェクトの決定を共通規約として読み込めません`);
    }
  }
}
