import type { ProjectGuidance, ProjectRefusal } from '@sacty/application/ports';
import { composeContext, decodeText, layerIncludes, maxLayerFiles } from '@sacty/config/context';
import { repositoryPermission } from '@sacty/config/permit';
import type { RepositoryPolicy } from '@sacty/config/permit';
import { composeSactyV1, defaultVersion } from '@sacty/config/sacty-v1';
import type { ContextVersion, GitLayer, LocalGuidance } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import { ContextFormat, definitionFiles } from '@sacty/contracts/project';
import { lookup } from '@sacty/system/worktree/files';

import { readLayers } from '../contextlayers.js';
import { GitSourceError } from '../gitsource.js';
import type { GitEntry, GitSource, GitSources } from '../gitsource.js';
import { unify } from './access.js';
import type { OpenedProject } from './access.js';
import { faultOf } from './fault.js';

const messages = {
  replaced:
    '運用者の指定により、登録した Git で決まる規約の代わりに、制御側に置かれたこの規約を使います。登録した Git の規約は自動では重ねません',
  noSubstitute:
    '登録した Git の規約では代用しません。運用者が、制御側のフォルダーと、運用設定の git_access の guidance と directories を確認してください',
  format: `運用者が指定した手元の規約は sacty-v1 形式だけです。編集者が ${definitionFiles.project} の context.format を sacty-v1 に直すか、運用者が運用設定の git_access.guidance からこのプロジェクトを外してください`,
} as const;

/** The place on this host that the operator has stated for this registration, if there is any. */
export function localGuidance({
  config,
  name,
}: Pick<OpenedProject, 'config' | 'name'>): LocalGuidance | undefined {
  return lookup(config.git_access?.guidance ?? {}, name);
}

/** Reads and composes the guidance of a project. Only the operator can replace what its definition selects. */
export async function readGuidance(project: OpenedProject): Promise<ProjectGuidance | ProjectRefusal> {
  const local = localGuidance(project);
  return local === undefined ? readDefined(project) : readLocal(project, local);
}

/** A failure is never made up for with the guidance in Git, because nobody would notice other rules. */
async function readLocal(
  { definition, name, policy, sources }: OpenedProject,
  { path = '.', ref, repo }: LocalGuidance,
): Promise<ProjectGuidance | ProjectRefusal> {
  if (definition.context.format !== ContextFormat.sactyV1) {
    return { fault: { code: 'invalid', message: `プロジェクト ${name}: ${messages.format}` } };
  }
  try {
    // The settings lead to this place and not the content of a repository, so no source is named here.
    const start = await sources.open({ repository: repo, ref });
    return markAnonymous(await readSactyV1(sources, start, path, messages.replaced), policy);
  } catch (error) {
    const { code, message } = faultOf(error, `プロジェクト ${name} の手元の規約`);
    return { fault: { code, message: `${message}。${messages.noSubstitute}` } };
  }
}

/** Reads what the definition selects, at the commit of the definition if it can. */
async function readDefined({
  config,
  definition,
  name,
  policy,
  source,
  sources,
}: OpenedProject): Promise<ProjectGuidance | ProjectRefusal> {
  const { format, path, ref, repo } = definition.context;
  try {
    const start =
      repo === undefined ? source : await sources.open({ repository: unify(repo, policy), ref }, source);
    const guidance =
      format === ContextFormat.sactyV1
        ? await readSactyV1(sources, start, path)
        : await readKouba(name, start, path, Object.keys(config.environments ?? {}));
    return markAnonymous(guidance, policy);
  } catch (error) {
    return { fault: faultOf(error, `プロジェクト ${name} の規約`) };
  }
}

/**
 * Notes that something was read without a login because nobody had permitted it.
 * A later check does not connect. Without this note, it could take a private
 * repository for a public one as soon as the list of the operator is gone.
 */
function markAnonymous(guidance: ProjectGuidance, policy: RepositoryPolicy): ProjectGuidance {
  const { snapshot } = guidance;
  const anonymous = (snapshot.origins ?? []).some(
    (origin) => !origin.startsWith('/') && repositoryPermission(origin, policy) === 'anonymous',
  );
  return anonymous ? { ...guidance, snapshot: { ...snapshot, anonymous } } : guidance;
}

/** The notice is about where the guidance starts. */
async function readSactyV1(
  sources: GitSources,
  start: GitSource,
  path: string,
  notice?: string,
): Promise<ProjectGuidance> {
  const { layers, origins, versions } = await readLayers(sources, start, path);
  const { pack, record, stages } = composeSactyV1(layers);
  if (notice !== undefined) {
    // With the name of the whole layer, the preview and the history of a request repeat it.
    record.warnings.unshift({ source: versions[versions.length - 1].name, message: notice });
  }
  const snapshot = {
    versions: [defaultVersion, ...versions],
    stages,
    digest: digest(stages),
    record,
    origins,
  };
  return pack === undefined ? { snapshot } : { snapshot, pack };
}

/**
 * Reads the format kouba as one layer, with the same rules as a layer from the
 * settings. Only the operator can permit decisions, tools and services, and the
 * definition of a project cannot. The environments are those of the operator.
 */
async function readKouba(
  name: string,
  source: GitSource,
  path: string,
  environments: string[],
): Promise<ProjectGuidance> {
  const { origin } = source;
  if (origin.kind !== 'remote') throw new GitSourceError('local');
  const found = await source.locate(path);
  if (found === undefined || found.kind === 'file') {
    const advice = `規約のフォルダーがありません。プロジェクトの編集者が ${definitionFiles.project} の context.path を直してください`;
    throw new GitSourceError('invalid', path, advice);
  }

  const { commit, ref = '', url } = origin;
  const directory = path === '.' ? undefined : path;
  const layer: GitLayer = { name, ref, ...(directory !== undefined && { directory }) };
  const prefix = directory === undefined ? 0 : directory.length + 1;
  const selected: [file: string, entry: GitEntry][] = [];
  for (const entry of await source.list(path, { recursive: true })) {
    const file = entry.path.slice(prefix);
    if (!layerIncludes(layer, file)) continue;
    if (entry.executable) throw new GitSourceError('unreadable', entry.path);
    selected.push([file, entry]);
  }
  if (selected.length === 0) throw new GitSourceError('invalid', path, '対象の規約ファイルがありません');
  if (selected.length > maxLayerFiles) throw new GitSourceError('limit', path);

  const contents = await source.read(selected.map(([, entry]) => entry));
  const files = Object.fromEntries(
    contents.map(({ data, path: place }, index) => {
      const text = decodeText(data);
      if (text === undefined) throw new GitSourceError('unreadable', place, 'UTF-8 で保存してください');
      return [selected[index][0], text];
    }),
  );
  const version: ContextVersion = { ...layer, origin: 'git', url: url.url, commit, digest: digest(files) };
  const allow = { mcp: [], services: [], environments };
  const stages = await composeContext({ git: [layer], layers: [], stages: {}, allow }, [{ version, files }]);
  return { snapshot: { versions: [version], stages, digest: digest(stages), origins: [url.url] } };
}
