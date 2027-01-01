import type { Config, Project } from '@sacty/contracts/config';
import { defaultBaseEnvironment } from '@sacty/contracts/project';
import type { NewInput } from '@sacty/contracts/task';
import { parseIssueUrl } from '@sacty/domain/input';
import { compact } from '@sacty/domain/input/fields';
import { resolveEnvironment } from '@sacty/domain/project';

import { ApplicationError, checkInput } from '../errors.js';
import { confirmDirect, isRegistered, openProject } from '../projects.js';
import { confirmRun } from '../runs.js';
import type { Dependencies } from '../service.js';
import { findProject, selectPlace, type Place } from './environments.js';

/** A request together with the only place where its work may happen. */
export interface Opened {
  /** Has the target and the number of an issue, but no longer the URL or what only confirmed them. */
  input: NewInput;
  place: Place;
}

const messages = {
  unread:
    'この起動方法では、Git の URL で登録したプロジェクトを読めません。管理者に起動の構成を確認してください',
  selector:
    'このプロジェクトの対象は運用設定の projects で決まります。対象は、Git の URL で登録したプロジェクトだけで指定できます',
  issue: 'Issue の URL が、このプロジェクトのリポジトリと一致しません。URL かプロジェクトを直してください',
} as const;

/**
 * Finds the project of a request. A registered one is read from Git exactly
 * once, and everything that follows uses this reading. Look for a repeated
 * request before, because that one must not depend on Git.
 */
export async function openRequest(
  { projects }: Pick<Dependencies, 'projects'>,
  config: Config,
  input: NewInput,
  signal?: AbortSignal,
): Promise<Opened> {
  const { project: name } = input;
  if (!isRegistered(config, name)) {
    const direct = findProject(config, name);
    // First, because the name can have stood for a registered project with targets before.
    confirmDirect(config, input, direct);
    const settled = settingsInput(input, direct);
    // Before the selection, because whoever was shown a backend could still use it then.
    confirmRun(config, input, direct);
    return { input: settled, place: selectPlace(config, settled) };
  }

  if (projects === undefined) throw new ApplicationError('settings', messages.unread);
  const registered = await openProject({ projects }, config, input, signal);
  const { issue, project, target } = registered;
  const settled = compact<NewInput>({
    ...input,
    context: undefined,
    issue,
    issue_url: undefined,
    preview: undefined,
    run: undefined,
    target,
  });
  confirmRun(config, input, project, registered);
  // The name stands for this project only, even if the settings have one of the same name.
  const place = selectPlace({ ...config, projects: { [name]: project } }, settled);
  return { input: settled, place: { ...place, registered } };
}

/** A project of the settings file is one repository, so there is nothing to select in it. */
function settingsInput(input: NewInput, project: Project): NewInput {
  const { issue_url, target } = input;
  if (target !== undefined) throw new ApplicationError('scope', messages.selector);
  const settled = compact<NewInput>({ ...input, preview: undefined, run: undefined });
  if (issue_url === undefined) return settled;
  const { github, number } = checkInput(() => parseIssueUrl(issue_url, 'syntax'));
  if (github.toLowerCase() !== issueRepository(project).toLowerCase()) {
    throw new ApplicationError('scope', messages.issue);
  }
  return compact<NewInput>({ ...settled, issue: number, issue_url: undefined });
}

export function issueRepository({ github }: Project): string {
  if (!github) throw new ApplicationError('scope', 'このプロジェクトの GitHub 連携を設定してください');
  return github;
}

/**
 * The place with the image that its definition names for the stages without an
 * environment. Call it only for work with such a stage, because no other work
 * depends on whether the operator offers this image.
 */
export function withBaseImage(config: Config, place: Place): Place {
  const { backend, backend_name, registered } = place;
  if (registered === undefined) return place;
  const { base_environment: name } = registered.definition.definition;
  // Unless somebody has registered this name, it stands for the image of the backend.
  if (name === defaultBaseEnvironment && !Object.hasOwn(config.environments ?? {}, name)) return place;
  const { environment, problem } = resolveEnvironment(config, name, backend_name);
  if (environment === undefined) {
    throw new ApplicationError('scope', `基本の作業環境 ${name} を使えません。${problem}`);
  }
  return { ...place, backend: { ...backend, image: environment.image } };
}
