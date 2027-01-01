import { parseGitUrl } from '@sacty/config/git-url';
import type { RepositoryPolicy } from '@sacty/config/permit';
import type { Config } from '@sacty/contracts/config';
import type { ProjectDefinition } from '@sacty/contracts/project';

import type { GitSource, GitSources } from '../gitsource.js';

/** A project whose definition has been read. It is only valid while its sources are lent. */
export interface OpenedProject {
  name: string;
  config: Config;
  policy: RepositoryPolicy;
  definition: ProjectDefinition;
  sources: GitSources;
  /** The repository at the commit of the definition. */
  source: GitSource;
}

/**
 * Names the registered repository by its registered URL. The sources tell
 * repositories apart by their URL, so another spelling could give a later commit.
 */
export function unify(repository: string, { registered }: RepositoryPolicy): string {
  return parseGitUrl(repository).key === parseGitUrl(registered).key ? registered : repository;
}
