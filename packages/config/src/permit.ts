import { configuredGithub } from '@sacty/contracts/github';
import { maxChecks } from '@sacty/contracts/config';
import type { Config, Environment, GitAccess } from '@sacty/contracts/config';
import type { ProjectFault, ProposalPermission, TargetDefinition } from '@sacty/contracts/project';
import { lookup } from '@sacty/domain/policy/shape';
import type { RepositoryPermission } from '@sacty/domain/project';
import { includes } from '@sacty/domain/project/compare';
import { adviseSelection } from '@sacty/domain/project/selectable';

import { parseGitProposal, parseGitScope, parseGitUrl } from './git-url.js';

export type { RepositoryPermission };

export interface RepositoryPolicy {
  /** What the operator has stated. */
  access: GitAccess | undefined;
  /** The registered URL of the project. */
  registered: string;
  /** False only if it is certain that a single person uses this installation. */
  shared: boolean;
}

export type TargetPermission =
  | {
      /** The local copy to work on. Never show this path or return it from an API. */
      checkout?: string;
      fault?: never;
    }
  | { fault: ProjectFault; checkout?: never };

export type EnvironmentCandidates =
  | {
      /** Preferred ones first. Never empty. */
      environments: string[];
      /** Why the other ones cannot be used, by name. */
      excluded: Record<string, string>;
      fault?: never;
    }
  | { fault: ProjectFault; environments?: never };

/**
 * The only rule for definitions, guidance, submodules and targets. Ask it
 * before any connection. Without a list, a single person may use what follows
 * from the registration itself, and a shared installation may use nothing. What
 * is only anonymous has to be read without credentials, and only as guidance.
 * Otherwise, the editor of a definition could use those of the operator to reach
 * a private repository.
 */
export function repositoryPermission(url: string, policy: RepositoryPolicy): RepositoryPermission {
  const { access, registered, shared } = policy;
  const repository = parseGitUrl(url);
  if (access?.repositories !== undefined) {
    return readScopes(access.repositories).some((covers) => covers(repository)) ? 'granted' : 'denied';
  }
  if (shared) return 'denied';
  const origin = parseGitUrl(registered);
  if (repository.key === origin.key) return 'granted';
  // SSH always identifies the operator, so it cannot be anonymous.
  return repository.host === origin.host && repository.transport === 'https' ? 'anonymous' : 'denied';
}

/** Finds an invalid URL when the settings are read, instead of at the first request. */
export function checkGitAccess({ checkouts = {}, proposals = [], repositories = [] }: GitAccess): void {
  readScopes(repositories);
  readProposals(proposals);
  readCheckouts(checkouts);
}

/**
 * The only rule for a pull request that changes the definition of a project. The
 * policy already names the registered URL, so nothing else can be the
 * destination. The permission is stated for that repository and not for a name:
 * every name and spelling of it shares one entry, and a name that moves to
 * another repository loses it. Ask again right before writing.
 */
export function permitProposal(policy: RepositoryPolicy): ProposalPermission {
  const { access, registered } = policy;
  const { key } = parseGitUrl(registered);
  const github = configuredGithub(registered, access?.github_hosts);
  if (repositoryPermission(registered, policy) !== 'granted') {
    return forbidden(
      `登録した Git ${registered} の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください`,
    );
  }
  if (github === undefined) {
    return forbidden(
      `${registered} は github.com にないため、設定変更の PR を作れません。差分を確認し、プロジェクトの編集者が Git で反映してください`,
    );
  }
  if (!readProposals(access?.proposals ?? []).includes(key)) {
    return forbidden(
      `${registered} に設定変更の PR を作る許可がありません。読み取りの許可とは別に、運用者が運用設定の git_access.proposals にこの URL を追加し、再起動してください`,
    );
  }
  return { github };
}

/**
 * Whether the operator permits work on a target, and where its local copy is.
 * Later steps read and publish code with the login of the operator, so it is not
 * enough that everyone can read the repository.
 */
export function permitTarget({ repository }: TargetDefinition, policy: RepositoryPolicy): TargetPermission {
  const github = configuredGithub(repository, policy.access?.github_hosts);
  if (repositoryPermission(repository, policy) !== 'granted') {
    const advice =
      policy.access?.repositories === undefined
        ? '登録した Git の外にあるコードは、公開されていても許可が必要です。運用者が運用設定に git_access.repositories を作り、この URL のほかに、登録した URL と規約の取得元もすべて書いて再起動してください'
        : '運用者が運用設定の git_access.repositories にこの URL を追加し、再起動してください';
    return forbidden(`${repository} のコードを扱う許可がありません。${advice}`);
  }
  const checkouts = findCheckouts(repository, policy.access);
  const [checkout] = checkouts;
  if (checkouts.length > 1) {
    return forbidden(
      `${repository} の作業先が複数あります。運用者が運用設定の git_access.checkouts を1件にまとめてください`,
    );
  }
  if (checkout !== undefined) return { checkout };
  if (github !== undefined) return {};
  return forbidden(
    `${repository} は github.com にないため、手元の作業先が必要です。運用者が運用設定の git_access.checkouts に割り当ててください`,
  );
}

/**
 * The local copies that are assigned to a repository, whatever spelling of its URL
 * is used. With more than one, nobody can tell which is meant, so use none.
 */
export function findCheckouts(repository: string, access: GitAccess | undefined): string[] {
  const { key } = parseGitUrl(repository);
  return readCheckouts(access?.checkouts ?? {})
    .filter((entry) => entry.key === key)
    .map(({ path }) => path);
}

/**
 * The registered environments that a target may use with the checks it selects.
 * The definition only narrows the list. Whether a backend has the image and
 * whether the environment suits the code are separate questions.
 */
export function matchEnvironments(
  { checks = [], environments: wanted, features }: TargetDefinition,
  registered: Config['environments'] = {},
): EnvironmentCandidates {
  const environments: string[] = [];
  const excluded: [string, string][] = [];
  for (const name of wanted ?? Object.keys(registered)) {
    const reason = mismatch(lookup(registered, name), checks);
    if (reason === undefined) environments.push(name);
    else excluded.push([name, reason]);
  }
  if (environments.length > 0) return { environments, excluded: Object.fromEntries(excluded) };
  // Often one reason holds for all of them, and the advice should not get lost behind it.
  const reasons = [...Map.groupBy(excluded, ([, reason]) => reason)]
    .map(([reason, group]) => `${group.map(([name]) => name).join('、')} は${reason}`)
    .join('。');
  const advice =
    features && excluded.some(([, error]) => error === '選んだ検証が未登録')
      ? '運用者が git_access.features の点検コマンドと、作業環境の checks、selectable_checks を確認してください。対象の checks もこの作業環境に登録した検証だけを指定できます'
      : (adviseSelection({ checks, environments: wanted }, registered) ??
        '運用者が運用設定の environments を確認するか、プロジェクトの編集者が対象の environments と checks を直してください');
  return forbidden(`使える作業環境がありません${reasons === '' ? '' : `（${reasons}）`}。${advice}`);
}

function mismatch(environment: Environment | undefined, selected: readonly string[][]): string | undefined {
  if (environment === undefined) return '未登録';
  const { checks = [], checks_on_change: rules = [], selectable_checks: selectable = [] } = environment;
  const known = [...checks, ...selectable];
  if (!selected.every((command) => includes(known, command))) return '選んだ検証が未登録';
  const always = [...checks, ...selected];
  if (always.length === 0) return '実行する検証がない';
  const all = [...always, ...rules.map(({ command }) => command)];
  const count = new Set(all.map((command) => JSON.stringify(command))).size;
  return count > maxChecks ? `検証が${maxChecks}件を超える` : undefined;
}

function readScopes(repositories: readonly string[]): ReturnType<typeof parseGitScope>[] {
  return repositories.map((entry, index) => {
    try {
      return parseGitScope(entry);
    } catch (error) {
      throw new Error(
        `git_access.repositories の${index + 1}件目: ${reasonOf(error)}。末尾の / は、その下のすべてのリポジトリを許す時だけ付けてください`,
        { cause: error },
      );
    }
  });
}

function readProposals(proposals: readonly string[]): string[] {
  return proposals.map((entry, index) => {
    try {
      return parseGitProposal(entry).key;
    } catch (error) {
      throw new Error(`git_access.proposals の${index + 1}件目: ${reasonOf(error)}`, { cause: error });
    }
  });
}

function readCheckouts(checkouts: Readonly<Record<string, string>>): { key: string; path: string }[] {
  return Object.entries(checkouts).map(([url, path], index) => {
    try {
      return { key: parseGitUrl(url).key, path };
    } catch (error) {
      throw new Error(`git_access.checkouts の${index + 1}件目: ${reasonOf(error)}`, { cause: error });
    }
  });
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'URL が不正です';
}

function forbidden(message: string): { fault: ProjectFault } {
  return { fault: { code: 'forbidden', message } };
}
