import type { Problem } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';
import { releaseWithdrawal, withdrawal, type Withdrawal } from '@sacty/domain/project';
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

/**
 * Whether the operator permits a draft on this repository before a person has
 * approved the change. Each entry is one repository, exactly as written.
 */
export function permitsDrafts({ config }: Pick<Settings, 'config'>, github: string | undefined): boolean {
  return github !== undefined && config.pr_first?.includes(github) === true;
}

/**
 * Call it with the settings in force before a step that can create the draft. The
 * method of a task is fixed at intake, but its permission is not.
 */
export function requireDrafts(settings: Pick<Settings, 'config'>, { github, pr_first: first }: Task): void {
  if (first !== true || permitsDrafts(settings, github)) return;
  throw new ApplicationError(
    'scope',
    'この公開先への PR の自動作成は、現在の運用設定では許可されていません。運用者が pr_first に公開先を戻してから、もう一度操作してください。戻さない場合は、検証済みの差分をパッチとして受け取れます',
  );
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
