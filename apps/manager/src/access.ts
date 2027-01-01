import { githubSite, validGithubId } from '@sacty/contracts/github';
import { createGitRules } from '@sacty/config/git-rules';
import { registeredImages } from '@sacty/config/images';
import type { Config, Project } from '@sacty/contracts/config';

/** What the operator has registered for one manager. A request can only select from it. */
export interface ManagerAccess {
  projects: readonly Project[];
  images: readonly string[];
  /**
   * Whether the operator permits a repository that only the definition of a
   * registered project names. Absent without a list, which a manager requires.
   */
  listed?: (github: string) => boolean;
  /**
   * Whether the definition of a registered project may decide on publishing to a
   * repository. That alone permits nothing. Absent if this manager never asks one.
   */
  definable?: (github: string) => boolean;
}

/** The name is the one that the controller uses for this manager. */
export function managerAccess(config: Config, name: string): ManagerAccess {
  const { defaults, git_access: git } = config;
  const projects = Object.values(config.projects).filter(({ backends = [] }) =>
    backends.length === 0 ? defaults.backend === name : backends.includes(name),
  );
  const images = registeredImages(config, name);
  if (git?.repositories === undefined) return { projects, images };
  // A manager serves whoever holds its token, so nothing follows from a registration.
  const rules = createGitRules(git, true);
  const listed = (github: string): boolean =>
    validGithubId(github, git.github_hosts ?? []) && rules.permission(githubSite(github).url) === 'granted';
  // A definition names no backend, so its targets only run on the default one.
  if (defaults.backend !== name) return { projects, images, listed };
  // Every project of the settings counts, also one of another manager or with a local source.
  const stated = Object.values(config.projects);
  const definable = (github: string): boolean =>
    listed(github) && !stated.some((project) => sameName(project.github, github));
  return { projects, images, listed, definable };
}

/**
 * A project of the settings with registered paths is read with exactly these,
 * neither more nor fewer. Without them, it permits the whole repository and
 * therefore any part of it. So does the list, unless one of these projects
 * limits what may be read of the repository.
 */
export function canRead(access: ManagerAccess, github = '', paths: readonly string[] = []): boolean {
  const registered = repositories(access, github).some(({ source_paths: allowed = [] }) => {
    const exact = allowed.length === paths.length && allowed.every((path, at) => path === paths[at]);
    return exact || allowed.length === 0;
  });
  if (registered) return true;
  if (github === '' || access.listed?.(github) !== true) return false;
  return !access.projects.some(
    (project) => (project.source_paths ?? []).length > 0 && sameName(project.github, github),
  );
}

/**
 * Whether a project of the settings with this branch permits publishing. The list
 * also covers guidance that is only read, so it does not permit writing.
 */
export function canPublish(access: ManagerAccess, github: string, branch: string): boolean {
  return branch !== '' && repositories(access, github).some((project) => project.branch === branch);
}

function repositories({ projects }: ManagerAccess, github: string): Project[] {
  return projects.filter((project) => {
    return github !== '' && project.source === 'github' && project.github === github;
  });
}

/** GitHub ignores the case. Another spelling must not get around a limit. */
function sameName(a = '', b: string): boolean {
  const key = (name: string): string => name.toLowerCase().replace(/\.git$/, '');
  return key(a) === key(b);
}
