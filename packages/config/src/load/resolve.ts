import { confluenceSite } from './confluence.js';
import { jiraSite } from './jira.js';
import type { Config, Database, Defaults, Provider } from '@sacty/contracts/config';
import { lookup } from '@sacty/system/worktree/files';

import { builtinAgents, builtinAlternates, builtinDefaults } from '../builtin.js';
import { validateAuth, validRef } from '../secrets.js';
import { resolveBackend } from './backend.js';
import { resolveContexts } from './context.js';
import { each } from './decode.js';
import { validateEnvironment } from './environment.js';
import { resolveGitAccess } from './git-access.js';
import { resolvePath } from './location.js';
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
  if (settings.operations) {
    config.operations = each('operations', settings.operations, (op) => {
      if (!lookup(config.backends ?? {}, op.backend)) throw new Error('外部操作の実行先を登録してください');
      return op;
    });
  }
  if (settings.jira) config.jira = each('jira', settings.jira, jiraSite);
  if (settings.confluence) {
    config.confluence = each('confluence', settings.confluence, confluenceSite);
    for (const name of Object.keys(config.confluence))
      if (Object.hasOwn(config.jira ?? {}, name)) throw new Error('サービス接続名の重複を解消してください');
  }
  if (access !== undefined) config.git_access = resolveGitAccess(access, baseDir);
  validateDefaults(config);
  each('environments', environments ?? {}, (item) => validateEnvironment(item, config));
  each('projects', config.projects, (project) => validateProject(project, config));
  validateDestinations(config);
  return config;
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
function validateDestinations({ projects, git_access }: Config): void {
  const all = [...Object.values(projects), ...Object.values(git_access?.features ?? {})];
  const targets = all.flatMap(({ pages = {} }) => Object.values(pages));
  if (new Set(targets.map(destination)).size !== targets.length) {
    throw new Error('同じ親の下に同じ題名の公開先が複数あります');
  }
}
