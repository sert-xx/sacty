import type { Config, Database, Defaults, Provider } from '@sacty/contracts/config';
import { lookup } from '@sacty/system/worktree/files';

import { builtinAgents, builtinAlternates, builtinDefaults } from '../builtin.js';
import { validateAuth, validRef } from '../secrets.js';
import { resolveBackend } from './backend.js';
import { resolveContexts } from './context.js';
import { each } from './decode.js';
import { validateEnvironment } from './environment.js';
import { resolveGitAccess } from './git-access.js';
import { resolvePath, validRepository } from './location.js';
import { destination } from './page.js';
import { resolveProject, validateProject } from './project.js';
import type { DatabaseFields, ProviderFields, Settings } from './settings.js';
import { standardBackend, standardExecution } from './standard.js';

/** A connection string can hold a password, so only its reference is accepted. */
export function validateDatabase(database: DatabaseFields): asserts database is Database {
  const { driver, dsn } = database;
  const local = (driver === '' || driver === 'sqlite') && dsn === '';
  const shared = (driver === 'postgres' || driver === 'mysql') && validRef(dsn);
  if (!local && !shared) {
    throw new Error('保存先に sqlite または postgres / mysql と接続文字列の参照 dsn を指定してください');
  }
}

/**
 * Applies the defaults and every rule. The input is left unchanged. Settings
 * with projects of their own have to be complete. Without any, they only serve
 * registered projects, which can be looked at before an AI is connected.
 */
export function resolveSettings(settings: Partial<Settings>, baseDir: string): Config {
  const { database, git_access: access, projects = {}, version } = settings;
  if (version !== 1) throw new Error('version: 1 を指定してください');
  const complete = Object.keys(projects).length > 0;
  const listed = Object.keys(settings.backends ?? {}).length > 0;
  if (complete && !listed) {
    throw new Error('projects を指定する設定には、実行先の backends も1つ以上必要です');
  }
  const standard = listed ? undefined : standardExecution();
  const backends: Settings['backends'] = standard?.backends ?? settings.backends ?? {};
  const environments = settings.environments ?? standard?.environments;
  const providers = each('providers', settings.providers ?? {}, (provider, name) =>
    resolveProvider(provider, name, baseDir),
  );
  const { orchestration = true, ...chosen } = settings.defaults ?? {};
  const connected = complete || Object.keys(providers).length > 0;
  const agents: Config['agents'] = connected ? builtinAgents(providers) : {};
  const contexts = resolveContexts(settings.contexts ?? {}, baseDir);
  const defaults: Defaults = {
    context: Object.keys(settings.contexts ?? {}).length === 0 ? 'default' : '',
    backend: standard === undefined ? '' : standardBackend,
    timeout_seconds: 900,
    concurrency: 2,
    max_reworks: 1,
    ...chosen,
    ...builtinDefaults(orchestration),
  };

  const config: Config = {
    version: 1,
    defaults,
    projects: each('projects', projects, (fields) => resolveProject(fields, defaults, baseDir)),
    contexts,
    providers,
    agents,
    backends: each('backends', backends, (backend) => resolveBackend(backend, baseDir)),
  };
  const alternates = builtinAlternates(providers);
  if (alternates !== undefined) config.alternates = alternates;
  if (environments !== undefined) config.environments = environments;
  if (database !== undefined) {
    validateDatabase(database);
    config.database = database;
  }
  if (access !== undefined) config.git_access = resolveGitAccess(access, baseDir);
  if (settings.pr_first !== undefined) config.pr_first = resolvePrFirst(settings.pr_first);
  validateDefaults(config);
  each('environments', environments ?? {}, (item) => validateEnvironment(item, config));
  each('projects', config.projects, (project) => validateProject(project, config));
  validateDestinations(config);
  return config;
}

/**
 * Every entry permits writing to one repository, so none is repaired or widened.
 * An error only gives the position, because the text can be a URL with a token.
 */
function resolvePrFirst(names: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const [index, name] of names.entries()) {
    const place = `pr_first の ${index + 1} 件目`;
    // The name that a URL leads to never has the suffix, so such an entry would have no effect.
    if (!validRepository(name) || /\.git$/i.test(name)) {
      throw new Error(
        `${place}: GitHub のリポジトリを owner/repo で1件ずつ指定してください。URL、末尾の .git、* は使えません`,
      );
    }
    // GitHub ignores the case. With a second spelling, removing one entry would not withdraw the permission.
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw new Error(
        `${place}: 同じリポジトリが複数あります。大文字と小文字の違いも確認し、1件にまとめてください`,
      );
    }
    seen.add(key);
  }
  return [...names];
}

function resolveProvider({ auth: fields }: ProviderFields, name: string, baseDir: string): Provider {
  const auth = { ...fields };
  validateAuth(name, auth);
  if (auth.auth_file !== undefined) auth.auth_file = resolvePath(baseDir, auth.auth_file);
  return { auth };
}

function validateDefaults({ backends = {}, contexts = {}, defaults }: Config): void {
  const { concurrency, max_reworks: reworks, timeout_seconds: timeout } = defaults;
  const within = (value: number, min: number, max: number): boolean => value >= min && value <= max;
  if (!within(timeout, 5, 7200) || !within(concurrency, 1, 16) || !within(reworks, 0, 8)) {
    throw new Error('期限は5〜7200秒、並列数は1〜16、自動修正は0〜8回です');
  }
  if (lookup(contexts, defaults.context) === undefined) {
    throw new Error('既定のコンテキストが存在しません。defaults.context に contexts の名前を指定してください');
  }
  if (lookup(backends, defaults.backend) === undefined) {
    throw new Error('既定の実行先が存在しません。defaults.backend に backends の名前を指定してください');
  }
}

/** Two targets with one destination would overwrite the page of each other. */
function validateDestinations({ projects }: Config): void {
  const targets = Object.values(projects).flatMap(({ pages = {} }) => Object.values(pages));
  if (new Set(targets.map(destination)).size !== targets.length) {
    throw new Error('同じ親の下に同じ題名の公開先が複数あります');
  }
}
