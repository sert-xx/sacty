import type { Sources } from '@sacty/application/ports';
import type { Project } from '@sacty/contracts/config';
import { inspectProject } from '@sacty/integrations/environment';
import type { GitHub } from '@sacty/integrations/github';
import { capture, resolve } from '@sacty/system/worktree';

/** Chooses between the repository on this host and the one on GitHub. */
export function createSources(github: Pick<GitHub, 'resolve' | 'inventory' | 'manifestFile'>): Sources {
  return {
    async resolve(project, signal) {
      const { source, github: repository = '', branch } = project;
      if (source === 'github') return github.resolve(repository, branch, signal);
      // The full name, because a tag can have the same short name.
      return resolve(localPath(project), `refs/heads/${branch}`, { signal });
    },
    async capture(project, commit, signal) {
      return capture(localPath(project), commit, { sources: project.source_paths, signal });
    },
    async survey(project, commit, environments, signal) {
      if (project.source !== 'github') localPath(project);
      return inspectProject(project, commit, environments, github, signal);
    },
  };
}

/** Without a directory, Git would read the repository around this process. */
function localPath({ path }: Project): string {
  if (path === '') {
    throw new Error(
      'この対象には手元の Git リポジトリがありません。projects の source と path を確認してください',
    );
  }
  return path;
}
