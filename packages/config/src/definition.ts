import { maxChecks, namePattern } from '@sacty/contracts/config';
import { digest, sha256 } from '@sacty/contracts/digest';
import { ContextFormat, defaultBaseEnvironment, definitionFiles } from '@sacty/contracts/project';
import type {
  Combination,
  ContextLocation,
  ProjectDefinition,
  ProjectFault,
  TargetDefinition,
} from '@sacty/contracts/project';
import { validateChecks } from '@sacty/domain/job';
import { short } from '@sacty/domain/policy';
import { inScope, inSources, safePath } from '@sacty/system/worktree';

import { parseGitUrl } from './git-url.js';
import { entries, explicit, fields, flag, integer, list, oneOf, text } from './load/decode.js';
import type { Decoder } from './load/decode.js';
import { checkRevision } from './load/location.js';
import { parseYaml } from './load/yaml.js';
import type { Node } from './load/yaml.js';

/**
 * Both files at the same commit. Undefined states that the commit has no such
 * file. A file that could not be read must never be passed as undefined.
 */
export type DefinitionContents = {
  readonly [File in keyof typeof definitionFiles]: Uint8Array | undefined;
};

export interface UsableDefinition {
  definition: ProjectDefinition;
  /** False if the repository only has guidance, which is enough for a preview and for work without code. */
  declared: boolean;
  /** Covers both files, including whether one of them is absent. */
  digest: string;
  warnings: string[];
  fault?: never;
}

export type DefinitionReading = UsableDefinition | { fault: ProjectFault; definition?: never };

interface ProjectFile {
  version: number;
  name: string;
  context: Partial<ContextLocation>;
  base_environment: string;
  pages?: string[];
}

const maxFile = 512 * 1024;
const maxName = 80;
const maxItems = 64;

// In every map below, a blank field is an error instead of an omission, because
// an omission selects a default or everything that is permitted.
const contextFields = explicit(
  fields<ContextLocation>({
    format: oneOf(...Object.values(ContextFormat)),
    repo: text,
    ref: text,
    path: text,
  }),
  'format',
  'repo',
  'ref',
  'path',
);

const projectFields = explicit(
  fields<ProjectFile>({
    version: integer,
    name: text,
    context: contextFields,
    base_environment: text,
    pages: unique(bounded(text, maxItems)),
  }),
  'version',
  'name',
  'context',
  'base_environment',
  'pages',
);

const repositoriesFields = explicit(
  fields<{ repositories: [string, Node][]; combinations: [string, Node][] }>({
    repositories: entries,
    combinations: entries,
  }),
  'repositories',
  'combinations',
);

const targetFields = explicit(
  fields<TargetDefinition>({
    repository: text,
    features: text,
    branch: text,
    environments: unique(bounded(text, maxItems)),
    source_paths: unique(bounded(text, maxItems)),
    allowed_paths: unique(bounded(text, maxItems)),
    checks: unique(bounded(bounded(text, maxItems), maxChecks)),
  }),
  'repository',
  'features',
  'branch',
  'environments',
  'source_paths',
  'allowed_paths',
  'checks',
);

/**
 * Reads what a repository defines about its project. An error in one target
 * only affects that target. Nothing here tells whether the operator permits it.
 */
export function readDefinition(registeredName: string, files: DefinitionContents): DefinitionReading {
  const { project, repositories } = files;
  const identity = definitionDigest(files);
  if (project === undefined) {
    return {
      definition: {
        name: registeredName,
        context: { format: ContextFormat.sactyV1, path: '.' },
        base_environment: defaultBaseEnvironment,
        targets: {},
      },
      declared: false,
      digest: identity,
      warnings: repositories === undefined ? [] : [unusedRepositories],
    };
  }

  let common: Omit<ProjectDefinition, 'targets' | 'faults'>;
  try {
    common = readProject(project);
  } catch (error) {
    return { fault: invalid(definitionFiles.project, error) };
  }
  let targets: Pick<ProjectDefinition, 'targets' | 'faults'> = { targets: {} };
  try {
    if (repositories !== undefined) targets = readTargets(repositories);
  } catch (error) {
    return { fault: invalid(definitionFiles.repositories, error) };
  }
  return { definition: { ...common, ...targets }, declared: true, digest: identity, warnings: [] };
}

/** Identifies a version, also one that nobody can use because of an error. */
export function definitionDigest({ project, repositories }: DefinitionContents): string {
  return digest({ project: contentHash(project), repositories: contentHash(repositories) });
}

/**
 * Why one file by itself is no definition, without any advice. The other file can
 * have an error as well, and people correct them one after the other.
 */
export function definitionFileError(file: keyof DefinitionContents, data: Uint8Array): string | undefined {
  try {
    if (file === 'project') readProject(data);
    else readTargets(data);
    return undefined;
  } catch (error) {
    return reasonOf(error);
  }
}

const unusedRepositories =
  `${definitionFiles.project} がないため、${definitionFiles.repositories} の対象は使いません。` +
  `使う場合は、プロジェクトの編集者が ${definitionFiles.project} を追加してください`;

function contentHash(data: Uint8Array | undefined): string | null {
  return data === undefined ? null : sha256(data);
}

function parse(data: Uint8Array): Node {
  if (data.byteLength > maxFile) throw new Error('512 KiB以内にしてください');
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('UTF-8 で保存してください');
  }
  return parseYaml(content);
}

function readProject(data: Uint8Array): Omit<ProjectDefinition, 'targets' | 'faults'> {
  const written = projectFields(parse(data), '');
  const { version, name, context, base_environment = defaultBaseEnvironment } = written;
  if (version !== 1) throw new Error('version には 1 を指定してください');
  if (name === undefined || !short(name, maxName)) {
    throw new Error(`name には${maxName}文字以内の1行の表示名を指定してください`);
  }
  if (!namePattern.test(base_environment)) {
    throw new Error('base_environment には運用者が登録した作業環境の名前を指定してください');
  }
  if (written.pages?.some((page) => !namePattern.test(page))) {
    throw new Error('pages には運用者が登録した反映先の名前を指定してください');
  }
  return {
    name,
    context: resolveContext(context ?? {}),
    base_environment,
    ...(written.pages && { pages: written.pages }),
  };
}

function resolveContext({ format, repo, ref, path = '.' }: Partial<ContextLocation>): ContextLocation {
  if (format === undefined) {
    throw new Error(`context.format に ${Object.values(ContextFormat).join(' または ')} を指定してください`);
  }
  if (path !== '.' && !safePath(path)) {
    throw new Error('context.path にはリポジトリの中の相対パスを指定してください。全体は . で表します');
  }
  if (ref !== undefined && repo === undefined) {
    throw new Error(
      'context.ref は context.repo と一緒に指定してください。登録した Git では既定ブランチを使います',
    );
  }
  if (ref !== undefined) checkRevision(ref, 'context.ref', 'ブランチ名またはタグ名');
  return {
    format,
    ...(repo !== undefined && { repo: repositoryUrl(repo, 'context.repo') }),
    ...(ref !== undefined && { ref }),
    path,
  };
}

const combinationFields = explicit(
  fields<Combination>({
    targets: unique(bounded(text, maxItems)),
    environment: text,
    checks: unique(bounded(bounded(text, maxItems), maxChecks)),
    required: flag,
  }),
  'targets',
  'environment',
  'checks',
  'required',
);

function readCombinations(nodes: [string, Node][], targets: Map<string, TargetDefinition>) {
  const result = new Map<string, Combination>();
  const faults: NonNullable<ProjectDefinition['combination_faults']> = [];
  for (const [name, node] of nodes) {
    const path = 'combinations.' + name;
    let affected: string[] | undefined;
    try {
      const { targets: names, environment, checks, required = true } = combinationFields(node, path);
      affected = names;
      if (
        !namePattern.test(name) ||
        !environment ||
        !namePattern.test(environment) ||
        !names ||
        names.length < 2 ||
        names.some((t) => !targets.has(t)) ||
        !checks?.length
      )
        throw new Error(path + ' に名前、登録済みの対象を2件以上、作業環境、検証を指定してください');
      within(path + '.checks', () => validateChecks(checks));
      result.set(name, { targets: names, environment, checks, required });
    } catch (error) {
      faults.push({ name, targets: affected, message: invalid(definitionFiles.repositories, error).message });
    }
  }
  return { combinations: Object.fromEntries(result), ...(faults.length && { combination_faults: faults }) };
}

function readTargets(
  data: Uint8Array,
): Pick<ProjectDefinition, 'targets' | 'faults' | 'combinations' | 'combination_faults'> {
  const { repositories, combinations } = repositoriesFields(parse(data), '');
  if (repositories === undefined) {
    throw new Error('repositories に対象を指定してください。対象がない場合は repositories: {} と書きます');
  }
  const targets = new Map<string, TargetDefinition>();
  const faults = new Map<string, ProjectFault>();
  for (const [index, [name, node]] of repositories.entries()) {
    try {
      if (!namePattern.test(name)) {
        throw new Error(
          `${index + 1}件目の対象の名前が不正です。英数字で始め、英数字と . _ - だけを63文字以内で使ってください`,
        );
      }
      targets.set(name, readTarget(node, `repositories.${name}`));
    } catch (error) {
      // A request cannot select the replacement, which is not a valid name either.
      const shown = namePattern.test(name) ? name : `（${index + 1}件目）`;
      faults.set(shown, invalid(definitionFiles.repositories, error));
    }
  }
  for (const names of duplicates(targets)) {
    const error = new Error(
      `${names.join('、')} は同じリポジトリ、ブランチ、取得範囲、変更範囲を指しています。1件にまとめるか、branch、source_paths、allowed_paths のどれかを分けてください`,
    );
    for (const name of names) {
      targets.delete(name);
      faults.set(name, { ...invalid(definitionFiles.repositories, error), code: 'ambiguous' });
    }
  }
  return {
    targets: Object.fromEntries(targets),
    ...(combinations?.length && readCombinations(combinations, targets)),
    ...(faults.size > 0 && { faults: Object.fromEntries(faults) }),
  };
}

function readTarget(node: Node, path: string): TargetDefinition {
  const written = targetFields(node, path);
  const { repository, branch, environments = [], checks } = written;
  if (repository === undefined) throw new Error(`${path}.repository に Git の URL を指定してください`);
  if (written.features !== undefined && !namePattern.test(written.features)) {
    throw new Error(`${path}.features には運用者が登録した機能の名前を指定してください`);
  }
  if (branch !== undefined) checkRevision(branch, `${path}.branch`, 'ブランチ名');
  if (!environments.every((name) => namePattern.test(name))) {
    throw new Error(`${path}.environments には運用者が登録した作業環境の名前を指定してください`);
  }
  checkPaths(written, path);
  if (checks !== undefined) within(`${path}.checks`, () => validateChecks(checks));
  return { ...written, repository: repositoryUrl(repository, `${path}.repository`) };
}

/** Follows the rules for a project in the settings, except that a wildcard is an error. */
function checkPaths(
  { source_paths: sources = [], allowed_paths: allowed = [] }: Partial<TargetDefinition>,
  path: string,
): void {
  // Paths are compared literally, so a wildcard would never match anything.
  const literal = (name: string): boolean => !/[*?]/.test(name);
  if (!sources.every((name) => inSources(name) && literal(name))) {
    throw new Error(
      `${path}.source_paths にはリポジトリの中の相対パスを指定してください。* と ?、認証情報、AI ツールの設定は指定できません`,
    );
  }
  if (!allowed.every((name) => inScope(name) && literal(name))) {
    throw new Error(
      `${path}.allowed_paths にはリポジトリの中の相対パスを指定してください。* と ?、認証情報、CI の定義は指定できません`,
    );
  }
  if (!allowed.every((name) => inScope(name, sources))) {
    throw new Error(`${path}.allowed_paths は source_paths の範囲内で指定してください`);
  }
  // Without a list of its own, the change is limited to the sources, and nobody may change these.
  if (allowed.length === 0 && !sources.every((name) => inScope(name))) {
    throw new Error(
      `${path}.source_paths に、変更できないファイル（CI の定義や .gitmodules）が含まれています。変更してよい範囲を allowed_paths に指定してください`,
    );
  }
}

/** Targets that differ in nothing a person could choose by. */
function duplicates(targets: ReadonlyMap<string, TargetDefinition>): string[][] {
  const groups = Map.groupBy(targets.keys(), (name) => {
    const {
      repository = '',
      branch,
      source_paths: sources = [],
      allowed_paths: allowed = sources,
    } = targets.get(name) ?? {};
    return JSON.stringify([parseGitUrl(repository).key, branch, sources.toSorted(), allowed.toSorted()]);
  });
  return [...groups.values()].filter(({ length }) => length > 1);
}

function repositoryUrl(url: string, path: string): string {
  return within(path, () => parseGitUrl(url).url);
}

/**
 * An empty list could mean everything or nothing. The length is checked before
 * the items, because aliases can repeat a long list at no cost to the author.
 */
function bounded<T>(item: Decoder<T>, max: number): Decoder<T[]> {
  const decode = list(item);
  return (node, path) => {
    if (node.kind === 'list' && (node.items.length === 0 || node.items.length > max)) {
      throw new Error(`${path} には1〜${max}件を指定してください。指定しない場合は項目ごと削除してください`);
    }
    return decode(node, path);
  };
}

function unique<T>(decode: Decoder<T[]>): Decoder<T[]> {
  return (node, path) => {
    const values = decode(node, path);
    if (new Set(values.map((value) => JSON.stringify(value))).size !== values.length) {
      throw new Error(`${path} に同じ指定が複数あります。1件にまとめてください`);
    }
    return values;
  };
}

function within<T>(path: string, step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw new Error(`${path}: ${reasonOf(error)}`, { cause: error });
  }
}

function invalid(file: string, error: unknown): ProjectFault {
  return {
    code: 'invalid',
    message: `${file}: ${reasonOf(error)}。プロジェクトの編集者が、登録した Git の既定ブランチで直してください`,
  };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : '定義が不正です';
}
