import { ApplicationError } from '@sacty/application/errors';
import { createGitRules } from '@sacty/config/git-rules';
import { findConfig, loadConfig, standardConfig } from '@sacty/config/load';
import { permitProposal } from '@sacty/config/permit';
import { readPricing } from '@sacty/config/pricing';
import { readRegistry, type Registry } from '@sacty/config/registry';
import type { Config } from '@sacty/contracts/config';
import type { PriceList, Pricing } from '@sacty/contracts/pricing';
import { defaultBaseEnvironment } from '@sacty/contracts/project';

import type { StartOptions } from './paths.js';

const messages = {
  missing:
    'プロジェクトの登録がありません。~/.sacty/config.yaml に projects: {名前: "Git の URL"} の形で書き、起動し直してください。運用設定に projects を書いている場合は、そのファイルを -config で指定してください。登録をすべて消して履歴だけを使う場合は、projects: {} と書いてください。登録せずに試すには配布物かビルド済みソースのルートで sh demo.sh を実行してください',
  cleared:
    'プロジェクトの登録がすべて消されています。履歴は見られますが、新しい依頼は作れず、終わっていない依頼は保留になります。続けるには、管理者が同じ名前と Git の URL の登録を戻し、再起動してから再試行してください',
} as const;

export interface LoadedSettings {
  config: Config;
  /** Whether a console may start processing the journal in the background. */
  automaticWork: boolean;
  /** Why a registered name cannot be used. The other ones still work. */
  problems: string[];
  /** What else the operator should know. Like the problems, it can be shown and stops nothing. */
  notices: string[];
}

/**
 * Reads the settings file, the registered projects and the prices for one start.
 * Neither a repository nor a login is touched, so that one project that cannot be
 * reached never keeps the others or the accepted tasks from continuing.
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
  config.pricing = await readPricing({ env, backends: Object.keys(config.backends ?? {}) });
  return {
    config,
    // Opening a preview in another directory must not treat missing settings
    // as a withdrawal. An explicitly cleared registry is still an operator action.
    automaticWork: file !== undefined || empty,
    problems: findProblems(config),
    notices: [
      ...(empty ? [messages.cleared] : []),
      ...registry.warnings,
      ...describeUnusedGuidance(config),
      ...describeUnusedChecks(config),
      ...describeUnusedFeatures(config),
      ...describeUnusedProposals(config),
      ...describeBaseImage(config),
      ...describeReplacedPrices(config.pricing),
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

function describeUnusedFeatures(config: Config): string[] {
  const rules = gitRules(config);
  const { registrations = {}, registration_faults: faults = {} } = config;
  return Object.entries(config.git_access?.features ?? {}).flatMap(([name, { url }]) => {
    if (Object.hasOwn(faults, name)) return [];
    if (!Object.hasOwn(registrations, name) || !rules.sameRepository(url, registrations[name])) {
      return [
        `${name}: 運用設定の git_access.features と一致する Git 登録がないため使いません。登録名と url を確認してください`,
      ];
    }
    return [];
  });
}

/** Permissions for a proposal that nobody can make. The URLs are checked already, so they hold no login. */
function describeUnusedProposals(config: Config): string[] {
  const { git_access: access, registrations = {} } = config;
  const rules = gitRules(config);
  return (access?.proposals ?? []).flatMap((url) => {
    const registered = Object.values(registrations).find((item) => rules.sameRepository(item, url));
    if (registered === undefined) {
      return [
        `${url}: 運用設定の git_access.proposals にありますが、登録した Git にないため使いません。登録した URL と同じか確認してください`,
      ];
    }
    // A registration that may not even be read already has its own problem.
    if (rules.permission(registered, registered) === 'denied') return [];
    const { fault } = permitProposal({ access, registered, shared: isShared(config) });
    return fault === undefined ? [] : [`運用設定の git_access.proposals: ${fault.message}`];
  });
}

/**
 * Without it, nobody would notice that a variable is misspelled or missing for
 * one of several processes. It names the models but never a rate.
 */
function describeReplacedPrices({ backends = {}, common, edition }: Pricing): string[] {
  const replaced = (list: PriceList): string =>
    Object.values(list)
      .flatMap((models) => Object.entries(models))
      .filter(([, { overridden }]) => overridden)
      .map(([model]) => model)
      .join('、');
  const places = [
    ['共通', replaced(common)],
    ...Object.entries(backends).map(([name, list]) => [`実行先 ${name}`, replaced(list)]),
  ].filter(([, models]) => models !== '');
  if (places.length === 0) return [];
  const listed = places.map(([place, models]) => `${place}（${models}）`).join('、');
  return [
    `費用の計算に、運用者が指定した単価を使います。${listed}。指定のない項目は、内蔵の ${edition} 版の単価です`,
  ];
}

/**
 * Written environments replace the standard ones, but the standard backend keeps
 * its image. On a host where another program owns that name, the tasks without an
 * environment would start in the image of that program instead of reporting that
 * their own is missing.
 */
function describeBaseImage({ backends, defaults, environments, registrations = {} }: Config): string[] {
  const name = defaultBaseEnvironment;
  if (Object.keys(registrations).length === 0) return [];
  if (environments === undefined || Object.hasOwn(environments, name)) return [];
  // The operator has written any other backend, and with it the image to use.
  const image = standardConfig().backends?.[defaults.backend]?.image;
  if (image === undefined || backends?.[defaults.backend]?.image !== image) return [];
  return [
    `運用設定の environments に ${name} がないため、コードを変えない依頼と作業環境の選択には、標準の ${image} を使います（プロジェクトが別の作業環境を指定した場合を除く）。別の名前で用意したか、この名前をほかの製品が使っているなら、environments に ${name} を加えて image を指定し、再起動してください`,
  ];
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
