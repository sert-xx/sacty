import type { ProjectReading, ProjectRefusal, Projects, ResolvedProject } from '@sacty/application/ports';
import { readDefinition } from '@sacty/config/definition';
import type { DefinitionContents } from '@sacty/config/definition';
import { repositoryPermission } from '@sacty/config/permit';
import type { Secrets } from '@sacty/config/secrets';
import type { Config } from '@sacty/contracts/config';
import { definitionFiles } from '@sacty/contracts/project';
import type { FixedDefinition } from '@sacty/contracts/project';
import { registeredUrl } from '@sacty/domain/project';
import { lookup } from '@sacty/system/worktree/files';

import { GitSourceError, withGitSources } from './gitsource.js';
import type { GitSource, GitSourceOptions } from './gitsource.js';
import type { OpenedProject } from './projects/access.js';
import { faultOf } from './projects/fault.js';
import { localGuidance, readGuidance } from './projects/guidance.js';
import { judgeTargets, resolveTarget } from './projects/target.js';

export interface ProjectOptions {
  /**
   * False only if it is certain that a single person uses this installation. The
   * rules that confirm an accepted task later have to use the same value.
   */
  shared: boolean;
  secrets: Secrets;
}

type Use<T> = (
  project: OpenedProject,
  fixed: FixedDefinition,
  warnings: string[],
) => Promise<T | ProjectRefusal>;

/** Reads the projects that Git defines. Nothing is kept between two calls. */
export function createProjects(options: ProjectOptions): Projects {
  return {
    read: (config, name, signal) =>
      withProject<ProjectReading>(options, config, name, signal, async (project, definition, warnings) => ({
        definition,
        warnings,
        ...judgeTargets(project),
        guidance: await readGuidance(project),
      })),
    resolve: (config, name, request, signal) =>
      withProject<ResolvedProject>(options, config, name, signal, async (project, definition) => {
        const target = await resolveTarget(project, request);
        if (target.fault !== undefined) return { fault: target.fault };
        const guidance = await readGuidance(project);
        if (guidance.fault !== undefined) return { fault: guidance.fault };
        return { ...target, definition, guidance };
      }),
  };
}

/** Lends one state of Git, so that everything about the project comes from the same versions. */
async function withProject<T>(
  { secrets, shared }: ProjectOptions,
  config: Config,
  name: string,
  signal: AbortSignal | undefined,
  use: Use<T>,
): Promise<T | ProjectRefusal> {
  const fault = lookup(config.registration_faults ?? {}, name);
  if (fault !== undefined) return { fault };
  const registered = registeredUrl(config, name);
  if (registered === undefined) {
    const message = `${name} は、Git の URL で登録したプロジェクトにありません。管理者が登録した名前を確認してください`;
    return { fault: { code: 'unregistered', message } };
  }

  const { git_access: access } = config;
  const policy = { access, registered, shared };
  const git: GitSourceOptions = {
    allows: ({ url }) => repositoryPermission(url, policy),
    // The definition is always remote. No directory of this host is offered unless the
    // operator has placed the guidance of this project there.
    directories: localGuidance({ config, name }) === undefined ? undefined : access?.directories,
    credentials: access?.credentials,
    secrets,
    signal,
  };
  let result: T | ProjectRefusal;
  try {
    result = await withGitSources<T | ProjectRefusal>(git, async (sources) => {
      const source = await sources.open({ repository: registered });
      const reading = readDefinition(name, await readFiles(source));
      if (reading.fault !== undefined) return { fault: reading.fault };
      const { definition, digest, warnings } = reading;
      const fixed: FixedDefinition = { url: registered, commit: commitOf(source), digest, definition };
      return use({ name, config, policy, definition, sources, source }, fixed, warnings);
    });
  } catch (error) {
    signal?.throwIfAborted();
    result = { fault: faultOf(error, `プロジェクト ${name} の定義`) };
  }
  // An interruption is not a fault of the project, wherever it was noticed.
  signal?.throwIfAborted();
  return result;
}

/** A link or a directory with one of the names is an error, not a missing file. */
async function readFiles(source: GitSource): Promise<DefinitionContents> {
  const names: readonly string[] = Object.values(definitionFiles);
  const entries = (await source.list('.')).filter(({ path }) => names.includes(path));
  const contents = new Map((await source.read(entries)).map(({ data, path }) => [path, data]));
  return {
    project: contents.get(definitionFiles.project),
    repositories: contents.get(definitionFiles.repositories),
  };
}

function commitOf({ origin }: GitSource): string {
  if (origin.kind === 'directory') throw new GitSourceError('local');
  return origin.commit;
}
