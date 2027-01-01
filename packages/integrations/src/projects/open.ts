import type { ProjectRefusal, RegisteredSource } from '@sacty/application/ports';
import type { DefinitionContents } from '@sacty/config/definition';
import { repositoryPermission } from '@sacty/config/permit';
import type { RepositoryPolicy } from '@sacty/config/permit';
import type { Secrets } from '@sacty/config/secrets';
import { definitionFiles } from '@sacty/contracts/project';

import { GitSourceError, withGitSources } from '../gitsource.js';
import type { GitSource, GitSourceOptions } from '../gitsource.js';
import type { OpenedProject } from './access.js';
import { faultOf } from './fault.js';
import { localGuidance } from './guidance.js';

export interface ProjectOptions {
  /**
   * False only if it is certain that a single person uses this installation. The
   * rules that confirm an accepted task later have to use the same value.
   */
  shared: boolean;
  secrets: Secrets;
}

/** The registered repository, whether or not its definition can be used. Only valid while its sources are lent. */
export type RegisteredProject = Omit<OpenedProject, 'definition'>;

export function policyOf({ config, url }: RegisteredSource, shared: boolean): RepositoryPolicy {
  return { access: config.git_access, registered: url, shared };
}

/** Lends one state of Git, so that everything about the project comes from the same versions. */
export async function withRegistered<T>(
  { secrets, shared }: ProjectOptions,
  registration: RegisteredSource,
  signal: AbortSignal | undefined,
  use: (project: RegisteredProject) => Promise<T | ProjectRefusal>,
): Promise<T | ProjectRefusal> {
  const { config, name, url: registered } = registration;
  const { git_access: access } = config;
  const policy = policyOf(registration, shared);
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
      return use({ name, config, policy, sources, source });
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
export async function readFiles(source: GitSource): Promise<DefinitionContents> {
  const names: readonly string[] = Object.values(definitionFiles);
  const entries = (await source.list('.')).filter(({ path }) => names.includes(path));
  const contents = new Map((await source.read(entries)).map(({ data, path }) => [path, data]));
  return {
    project: contents.get(definitionFiles.project),
    repositories: contents.get(definitionFiles.repositories),
  };
}

export function commitOf({ origin }: GitSource): string {
  if (origin.kind === 'directory') throw new GitSourceError('local');
  return origin.commit;
}
