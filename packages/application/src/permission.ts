import type { Config, Project } from '@sacty/contracts/config';
import type { Problem } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import {
  demoImage,
  releaseWithdrawal,
  resolveEnvironment,
  withdrawal,
  type Withdrawal,
} from '@sacty/domain/project';
import { recipientsOf } from '@sacty/domain/recipients';
import { reliedProviders } from '@sacty/domain/switching';

import { ApplicationError, callPort } from './errors.js';
import type { Settings } from './ports.js';
import type { Dependencies } from './service.js';

/**
 * The way on for every cause behind one code. A person can have changed any of
 * the sections on purpose, and an update can withdraw an agent that no setting
 * brings back, so a new request always has to be offered as well.
 */
function restore(sections: string): string {
  return `運用者が、${sections} のうち変えた項目を元の内容に戻し、再起動してから再試行してください。新しい設定のまま進める場合や、戻しても進まない場合は、新しい依頼を作成してください`;
}

/** Why a task stops if its permission was withdrawn after intake. */
export const revoked: Readonly<Problem> = {
  code: 'revoked',
  message: `プロジェクト、規約、作業環境、担当の AI の接続または実行先が、現在の運用設定では許可されていません。${restore('projects、contexts、environments、backends、providers、git_access')}`,
};

/** None of them names a repository or a path, because the message is stored with the task. */
const problems: Readonly<Record<Withdrawal, Readonly<Problem>>> = {
  revoked,
  unregistered: {
    code: 'unregistered',
    message:
      'このプロジェクトの登録がないか、登録に不備があります。管理者が同じ名前と Git の URL の登録を戻し、再起動してから再試行してください',
  },
  moved: {
    code: 'moved',
    message:
      '同じ名前に別の Git の URL が登録されています。この依頼は受付時の Git だけで続けられます。管理者が元の URL に戻して再起動してから再試行するか、新しい依頼を作成してください',
  },
  forbidden: {
    code: 'forbidden',
    message: `対象、規約の取得元、作業環境、検証、担当の AI の接続または実行先が、現在の運用設定では許可されていません。git_access.repositories を項目ごと消した場合も、一覧だけで許可していた Git は使えません。使用中の対象の git_access.checkouts を変えるか消した場合も、別の場所では続けません。${restore('git_access、environments、backends、providers')}`,
  },
};

/** A permission was withdrawn after intake. The problem tells which one and who can restore it. */
export class WithdrawnError extends ApplicationError {
  readonly problem: Readonly<Problem>;

  constructor(reason: Withdrawal) {
    const problem = problems[reason];
    super('scope', problem.message);
    this.name = 'WithdrawnError';
    this.problem = problem;
  }
}

/**
 * Call it right before a step that relies on the settings fixed at intake and
 * that runs an agent or leads to one. It reads the settings in force and returns
 * them only if they still permit all of the fixed ones. Use the returned
 * settings for that step, never those of an earlier call.
 *
 * It rejects with a `WithdrawnError`, whose code is `scope`, if a permission was
 * withdrawn. Any other failure only means that the settings could not be read,
 * so it must not revoke the task.
 */
export function confirmPermission(
  deps: Pick<Dependencies, 'settings'>,
  task: Task,
  pinned: Pinned,
  signal?: AbortSignal,
): Promise<Settings> {
  // A provider that has worked must still be permitted. One that has not is only left out.
  const relied = reliedProviders(task, pinned);
  return confirm(deps, (current) => withdrawal(task, pinned, current, relied), signal);
}

/**
 * The same for a step that never leads to an agent: the approval of a verified
 * version, a share or a publication. Such a step does not need the connection of
 * an agent. Every other permission has to stand as before.
 */
export function confirmWithoutAgents(
  deps: Pick<Dependencies, 'settings'>,
  task: Task,
  pinned: Pinned,
  signal?: AbortSignal,
): Promise<Settings> {
  return confirm(deps, (current) => releaseWithdrawal(task, pinned, current), signal);
}

/** What a request can select for a project. An empty list of backends permits all of them. */
type Selectable = Pick<Project, 'backends' | 'environments' | 'source'>;

/**
 * Whether a new change of this project can become a draft before a person has
 * approved it. Ask only about a project that the operator has registered,
 * because the registration is what selects this method. Without a real agent, a
 * change is only an example and never leaves by itself. A project that only
 * runs such examples does not qualify, whatever the other ones use.
 *
 * Before a request, one real choice is enough. Intake knows what the request has
 * selected, so it also has to leave out every request that can run an example.
 *
 * It is no permission to write. Before every publication, `confirmWithoutAgents`
 * compares the registration and the access to Git with the settings in force.
 */
export function permitsDrafts(
  { config }: Pick<Settings, 'config'>,
  project: Selectable & Pick<Project, 'github'>,
): boolean {
  // Documents never lead to a change.
  return Boolean(project.github) && project.source !== 'notes' && reachesAgent(config, project);
}

/**
 * The same for the targets of all registered projects, as far as it is known
 * without Git. A definition can only select from the environments of the operator.
 */
export function permitsRegisteredDrafts({ config }: Pick<Settings, 'config'>): boolean {
  return reachesAgent(config, { environments: Object.keys(config.environments ?? {}) });
}

/** Whether any selection runs a real agent. An environment replaces the image of its backend. */
function reachesAgent(
  config: Config,
  { backends: permitted = [], environments = [], source }: Selectable,
): boolean {
  if (recipientsOf(config).length === 0) return false;
  const { backends = {} } = config;
  return (permitted.length > 0 ? permitted : Object.keys(backends)).some((name) => {
    const backend = lookup(backends, name);
    // Only a shared environment can fetch the source by itself.
    if (backend === undefined || (source === 'github' && backend.workspace !== 'task')) return false;
    if (environments.length === 0) return !demoImage(backend.image);
    return environments.some((environment) => {
      const resolved = resolveEnvironment(config, environment, name).environment;
      return resolved !== undefined && !demoImage(resolved.image);
    });
  });
}

async function confirm(
  { settings }: Pick<Dependencies, 'settings'>,
  judge: (current: Settings) => Withdrawal | undefined,
  signal: AbortSignal | undefined,
): Promise<Settings> {
  const current = await callPort(() => settings(signal), signal);
  const reason = judge(current);
  if (reason !== undefined) throw new WithdrawnError(reason);
  return current;
}
