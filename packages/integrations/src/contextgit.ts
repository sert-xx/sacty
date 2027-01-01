import type { Contexts, ContextSelection } from '@sacty/application/ports';
import { composeContext } from '@sacty/config/context';
import { profile } from '@sacty/config/load';
import type { Config } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ContextFiles, ContextSnapshot } from '@sacty/contracts/task';
import { lookup } from '@sacty/system/worktree/files';

import { hostedApi, type GitHubApi } from './contextgit/api.js';
import { editContext } from './contextgit/edit.js';
import { ContextGitError } from './contextgit/error.js';
import { ContextReader } from './contextgit/reader.js';
import { callApi, systemGh } from './github/gh.js';

export type { GitHubApi } from './contextgit/api.js';
export { ContextGitError } from './contextgit/error.js';
export type { ContextGitFailure } from './contextgit/error.js';

/** Uses the login of the gh command on this host. */
export const systemApi: GitHubApi = (path, signal, payload, host) =>
  callApi(systemGh, host ? { host, path } : path, signal, payload);

/** Reads the rules at fixed commits, from local repositories or through GitHub. */
export function createContexts(connection: GitHubApi = systemApi): Contexts {
  const api = hostedApi(connection);
  return {
    layers: (config, name) => profile(config, name).git,
    load: (config, names, selection, signal) => loadContexts(api, config, names, selection, signal),
    files: (config, name, signal) => openFiles(api, config, name, signal),
    edit: (settings, edit, signal) => editContext(api, settings, edit, undefined, signal),
    propose: (settings, edit, proposal, signal) => editContext(api, settings, edit, proposal, signal),
  };
}

async function loadContexts(
  api: GitHubApi,
  config: Config,
  names: readonly string[],
  { project, commit }: ContextSelection,
  signal?: AbortSignal,
): Promise<Record<string, ContextSnapshot>> {
  const reader = new ContextReader(api);
  if (commit !== undefined) pinProject(reader, config, project, commit);
  const snapshots: [string, ContextSnapshot][] = [];
  for (const name of new Set(names)) {
    const selected = profile(config, name);
    const { documents, versions } = await reader.read(selected, { project, signal });
    const stages = await composeContext(selected, documents, project);
    snapshots.push([name, { versions, stages, digest: digest(stages) }]);
  }
  return Object.fromEntries(snapshots);
}

/** Rules in the project itself have to match the commit that a task starts from. */
function pinProject(reader: ContextReader, config: Config, name: string | undefined, commit: string): void {
  const project = name === undefined ? undefined : lookup(config.projects, name);
  if (project === undefined) throw new ContextGitError('policy');
  const { source, path, github, branch } = project;
  reader.pin(source === 'github' ? { github } : { path }, branch, commit);
}

/** The text can be read even if it cannot be composed, so that it can be repaired. */
async function openFiles(
  api: GitHubApi,
  config: Config,
  name: string,
  signal?: AbortSignal,
): Promise<ContextFiles> {
  const selected = profile(config, name);
  const { documents } = await new ContextReader(api).read(selected, { editing: true, signal });
  // The path on this host must not leave the control process.
  return { layers: selected.git.map((layer) => ({ ...layer, path: undefined })), documents };
}
