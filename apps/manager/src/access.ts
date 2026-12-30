import type { Config, Project } from '@sacty/contracts/config';

/** What the operator has registered for one manager. A request can only select from it. */
export interface ManagerAccess {
  projects: readonly Project[];
  images: readonly string[];
}

/** The name is the one that the controller uses for this manager. */
export function managerAccess(config: Config, name: string): ManagerAccess {
  const projects = Object.values(config.projects).filter(({ backends = [] }) =>
    backends.length === 0 ? config.defaults.backend === name : backends.includes(name),
  );
  return { projects, images: Object.values(config.environments ?? {}).map(({ image }) => image) };
}

/** Reading requires exactly the registered paths, neither more nor fewer. */
export function canRead(access: ManagerAccess, github = '', paths: readonly string[] = []): boolean {
  return repositories(access, github).some(({ source_paths: allowed = [] }) => {
    return allowed.length === paths.length && allowed.every((path, at) => path === paths[at]);
  });
}

export function canPublish(access: ManagerAccess, github: string, branch: string): boolean {
  return branch !== '' && repositories(access, github).some((project) => project.branch === branch);
}

function repositories({ projects }: ManagerAccess, github: string): Project[] {
  return projects.filter((project) => {
    return github !== '' && project.source === 'github' && project.github === github;
  });
}
