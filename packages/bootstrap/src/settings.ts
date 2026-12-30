import { ApplicationError } from '@sacty/application/errors';
import { createGitRules } from '@sacty/config/git-rules';
import { findConfig, loadConfig, standardConfig } from '@sacty/config/load';
import { readRegistry, type Registry } from '@sacty/config/registry';
import type { Config } from '@sacty/contracts/config';

import type { StartOptions } from './paths.js';

const messages = {
  missing:
    'プロジェクトの登録がありません。~/.sacty/config.yaml に projects: {名前: "Git の URL"} の形で書き、起動し直してください。運用設定に projects を書いている場合は、そのファイルを -config で指定してください。登録をすべて消して履歴だけを使う場合は、projects: {} と書いてください',
  cleared:
    'プロジェクトの登録がすべて消されています。履歴は見られますが、新しい依頼は作れず、終わっていない依頼は保留になります。続けるには、管理者が同じ名前と Git の URL の登録を戻し、再起動してから再試行してください',
} as const;

export interface LoadedSettings {
  config: Config;
  /** Why a registered name cannot be used. The other ones still work. */
  problems: string[];
  /** What else the operator should know. Like the problems, it can be shown and stops nothing. */
  notices: string[];
}

/**
 * Reads the settings file and the registered projects for one start. Neither a
 * repository nor a login is touched, so that one project that cannot be reached
 * never keeps the others or the accepted tasks from continuing.
 */
export async function loadSettings(
  options: StartOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LoadedSettings> {
  const file = options.optionalConfig ? await findConfig(options.config) : await loadConfig(options.config);
  const settings = file ?? standardConfig();
  const registry = await readRegistry({
    env,
    settingsProjects: Object.keys(settings.projects),
    state: options.state,
  });
  const config = combine(settings, registry);
  // Never only one field: a connection from the file must not reach another driver.
  if (options.database !== undefined) config.database = options.database;
  const empty = !hasProjects(config);
  if (empty && registry.cleared !== true) throw new ApplicationError('invalid', messages.missing);
  return {
    config,
    problems: findProblems(config),
    notices: [
      ...(empty ? [messages.cleared] : []),
      ...registry.warnings,
      ...describeUnusedGuidance(config),
      ...describeUnusedChecks(config),
      ...describeGaps(config, file === undefined),
    ],
  };
}

/**
 * Whether several people can use this installation. Only a journal on this host
 * excludes it, because every console for others requires a database on a server.
 */
export function isShared({ database }: Pick<Config, 'database'>): boolean {
  return Boolean(database?.dsn);
}

/** What the start reports and what the application later confirms follow the same rules. */
export function gitRules(config: Pick<Config, 'database' | 'git_access'>): ReturnType<typeof createGitRules> {
  return createGitRules(config.git_access, isShared(config));
}

/** A name in both places is taken out of both, because nobody can tell which one is meant. */
function combine(settings: Config, { faults, registrations }: Registry): Config {
  const projects = Object.entries(settings.projects).filter(([name]) => !Object.hasOwn(faults, name));
  const config: Config = { ...settings, projects: Object.fromEntries(projects) };
  if (Object.keys(registrations).length > 0) config.registrations = registrations;
  if (Object.keys(faults).length > 0) config.registration_faults = faults;
  return config;
}

/**
 * Without any, a start only continues if somebody has cleared the list. A start
 * in the wrong directory would hold every accepted task as withdrawn.
 */
function hasProjects({ projects, registration_faults: faults = {}, registrations = {} }: Config): boolean {
  return [projects, registrations, faults].some((names) => Object.keys(names).length > 0);
}

function findProblems(config: Config): string[] {
  const { registration_faults: faults = {}, registrations = {} } = config;
  const rules = gitRules(config);
  const denied = Object.entries(registrations).filter(([, url]) => rules.permission(url, url) === 'denied');
  return [
    ...Object.entries(faults).map(([name, { message }]) => `${name}: ${message}`),
    ...denied.map(
      ([name]) =>
        `${name}: 登録した Git の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください`,
    ),
  ];
}

/** A misspelled name would otherwise leave a project with the guidance of its Git, and nobody would know. */
function describeUnusedGuidance({
  git_access: access,
  registration_faults: faults = {},
  registrations = {},
}: Config): string[] {
  const unknown = Object.keys(access?.guidance ?? {}).filter(
    (name) => !Object.hasOwn(registrations, name) && !Object.hasOwn(faults, name),
  );
  return unknown.map(
    (name) =>
      `${name}: 運用設定の git_access.guidance にありますが、Git の URL で登録したプロジェクトにないため使いません。つづりが違うと、そのプロジェクトは登録した Git の規約を使います`,
  );
}

/**
 * Added checks that no task of the registered project can use. Whether a target
 * has the stated repository is only known from Git, which a start does not read.
 */
function describeUnusedChecks(config: Config): string[] {
  const { git_access: access, registration_faults: faults = {}, registrations = {} } = config;
  const rules = gitRules(config);
  return Object.entries(access?.added_checks ?? {}).flatMap(([name, targets]) => {
    // A registration with an error already has its own problem.
    if (Object.hasOwn(faults, name)) return [];
    if (!Object.hasOwn(registrations, name)) {
      return [
        `${name}: 運用設定の git_access.added_checks にありますが、Git の URL で登録したプロジェクトにないため使いません。登録名のつづりを確認してください`,
      ];
    }
    return Object.entries(targets)
      .filter(([, { url }]) => !rules.sameRepository(url, registrations[name]))
      .map(
        ([target]) =>
          `${name}: 運用設定の git_access.added_checks にある対象 ${target} の url が、登録した Git と違うため使いません`,
      );
  });
}

function describeGaps({ providers }: Config, standard: boolean): string[] {
  const gaps: string[] = [];
  if (Object.keys(providers).length === 0) {
    gaps.push(
      'AI の接続先がないため、使えるのは登録の確認とプレビューまでです。依頼するには、運用設定の providers に claude か codex の認証を指定し、-config で渡してください',
    );
  }
  if (standard) {
    gaps.push('運用設定のファイルがないため、手元の Docker と標準のイメージを使います');
  }
  return gaps;
}
