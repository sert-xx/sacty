import { auditCommands } from './extra/audit.js';
import { operationCommands } from './extra/operations.js';
import { bundleCommands } from './extra/bundles.js';
import { automationCommands } from './extra/automation.js';
import { reviewCommands } from './extra/reviews.js';
import { type OperatorService, resolvePaths, type StartOptions } from '@sacty/bootstrap/start';
import { ActionKind, type Catalog, type Creator } from '@sacty/contracts/task';

import { actions } from './actions.js';
import { type Command, type CommandContext, formatJson, type OutputContext } from './command.js';
import { convert } from './convert.js';
import { create, prepare } from './create.js';
import { runExtra } from './extra.js';
import { HelpRequest, invalid } from './extra/arguments.js';
import type { Sibling } from './launch.js';
import { migrateV1, migrationUsage } from './migrate.js';
import { CommandOptions } from './options.js';
import { checkOutstanding } from './outstanding.js';
import { projectEdit } from './project-edit.js';
import { projects } from './projects.js';
import { RemoteClient } from './remote/client.js';
import { createRemoteService } from './remote/service.js';
import { checkSettings, showGuidance } from './settings.js';
import { show } from './show.js';
import { diff, history, list, logs, patch, survey, work } from './tasks.js';
import { productVersion, upUsage, usage } from './usage.js';

/** Everything outside this program that a command can reach. */
export interface Host {
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** Adds no line break. */
  write: (text: string) => void;
  /** Like write, but only for a person at the terminal and never a part of the output. */
  remark: (text: string) => void;
  /** The whole standard input, up to the usual or the given number of bytes. */
  read: (limit?: number) => Promise<string>;
  /** Whether the output goes to a terminal. */
  interactive: boolean;
  open: (options: StartOptions, signal: AbortSignal) => Promise<OperatorService>;
  /** Continues as another installed program. */
  launch: (program: Sibling, args: readonly string[]) => Promise<void>;
}

interface Globals {
  config: string;
  state: string;
  driver: string;
  dsn: string;
  server: string;
  accessRef: string;
  adminRef: string;
  json: boolean;
  version: boolean;
  managed: boolean;
  /** The name of the command and its arguments. */
  rest: string[];
}

const localCreator: Creator = { id: 'local', name: 'ローカル利用者', source: 'local' };

const commands: ReadonlyMap<string, Command> = new Map<string, Command>([
  ['create', create],
  ['prepare', prepare],
  ['projects', projects],
  ['project-edit', projectEdit],
  ['list', list],
  ['show', show],
  ['history', history],
  ['logs', logs],
  ['diff', diff],
  ['patch', patch],
  ['survey', survey],
  ['work', work],
  ...actions,
]);

const extraCommands: ReadonlySet<string> = new Set([
  'recall',
  'feedback',
  'learn',
  'develop',
  ...reviewCommands.keys(),
  ...automationCommands.keys(),
  ...bundleCommands.keys(),
  ...operationCommands.keys(),
  ...auditCommands.keys(),
  'reassign',
  'knowledge',
  'context-edit',
  'page-preview',
  'page-publish',
  'page-reconcile',
  'page-release',
  'sharing',
  'artifact',
  'decisions',
]);

/** The others need the journal or the settings of the service. */
const remoteCommands: ReadonlySet<string> = new Set([
  'catalog',
  'projects',
  'project-edit',
  'context',
  'survey',
  'prepare',
  'create',
  'list',
  'show',
  'recall',
  'feedback',
  'learn',
  'develop',
  ...reviewCommands.keys(),
  ...automationCommands.keys(),
  ...bundleCommands.keys(),
  ...operationCommands.keys(),
  ...auditCommands.keys(),
  'reassign',
  'knowledge',
  'context-edit',
  'sharing',
  ...[...actions.keys()].filter((name) => name !== ActionKind.replan),
]);

export async function runProgram(args: readonly string[], host: Host): Promise<void> {
  let usageText = usage;
  try {
    const globals = readGlobals(args);
    const [name = 'help', ...rest] = globals.rest;
    if (globals.version || name === 'version') {
      host.write(`sacty-v2 ${productVersion}\n`);
      return;
    }
    if (name === 'help') throw new HelpRequest();
    // An old deployment has to learn how to migrate, whatever else it requests.
    if (globals.managed || host.env.SACTY_V2_SETTINGS === 'database' || name === 'settings') {
      throw retiredSettings();
    }
    if (name === 'migrate-v1') {
      if (/^--?(?:h|help)$/.test(rest[0] ?? '')) {
        host.write(migrationUsage);
        return;
      }
      if (
        globals.json ||
        globals.server ||
        globals.config ||
        globals.state ||
        globals.driver ||
        globals.dsn ||
        globals.accessRef ||
        globals.adminRef
      )
        throw invalid('migrate-v1 はローカルの ~/.sacty 専用です。共通オプションは使えません。');
      await migrateV1(
        rest,
        host.env,
        host.write,
        host.interactive && process.stdin.isTTY ? host.signal : undefined,
      );
      return;
    }
    const command = name === 'convert-v1' ? convert : commands.get(name);
    if (name === 'up') usageText = upUsage;
    if (command !== undefined) usageText = `${command.usage}\n`;
    // Before anything is opened, because a person may still have to set it up.
    if (/^--?(?:h|help)$/.test(rest[0] ?? '') && !continuesElsewhere(name)) throw new HelpRequest();
    // Before the server is considered, because the input must never leave this process.
    if (command === convert) {
      await convert.run(rest, { json: globals.json, read: host.read, write: host.write });
      return;
    }
    const server = globals.server || host.env.SACTY_V2_SERVER || '';
    if (server === '') await runLocal(name, rest, globals, host);
    else await runRemote(name, rest, server, globals, host);
  } catch (error) {
    if (!(error instanceof HelpRequest)) throw error;
    host.write(usageText);
  }
}

function readGlobals(args: readonly string[]): Globals {
  const options = new CommandOptions();
  const config = options.text('config');
  const state = options.text('state');
  const driver = options.text('driver');
  const dsn = options.text('dsn-ref');
  const server = options.text('server');
  const access = options.text('access-ref');
  const admin = options.text('admin-ref');
  const json = options.flag('json');
  const version = options.flag('version');
  // Still recognized, so that it is explained instead of ignored.
  const managed = options.flag('managed');
  const rest = options.parseLeading(args);
  return {
    config: config.value,
    state: state.value,
    driver: driver.value,
    dsn: dsn.value,
    server: server.value,
    accessRef: access.value,
    adminRef: admin.value,
    json: json.value,
    version: version.value,
    managed: managed.value,
    rest,
  };
}

async function runLocal(name: string, args: readonly string[], globals: Globals, host: Host): Promise<void> {
  const { config, state, driver, dsn, adminRef } = globals;
  if (name === 'serve' || name === 'up') {
    // The other program applies the environment and the defaults itself.
    const common = { config, state, driver, 'dsn-ref': dsn, 'admin-ref': adminRef };
    const options = name === 'up' ? localConsole(args, host.env) : args;
    await host.launch('sacty-control', [...given(common), 'serve', ...options]);
    return;
  }
  if (name === 'manager' || name === 'bridge') {
    await host.launch('sacty-manager', [...given({ config }), name, ...args]);
    return;
  }
  if (name === 'catalog') throw invalid('catalog は遠隔専用です。-server で接続先を指定してください');

  const paths = resolvePaths({ config, state, driver, dsn }, host.env);
  const output: OutputContext = { json: globals.json, signal: host.signal, write: host.write };
  if (name === 'check') {
    const options = new CommandOptions();
    const outstanding = options.flag('outstanding');
    options.parse(args);
    const check = outstanding.value ? checkOutstanding : checkSettings;
    await check({ paths, env: host.env }, output);
    return;
  }
  if (name === 'context') {
    await showGuidance(args, { paths, env: host.env }, output);
    return;
  }
  // A misspelled command must not create a journal.
  if (!commands.has(name) && !extraCommands.has(name)) throw unknownCommand(name);
  const { service, publishFrom, close } = await host.open(paths, host.signal);
  try {
    await runCommand(name, args, commandContext(globals, host, { service, publishFrom, remote: false }));
  } finally {
    await close();
  }
}

/** The local entry point uses one port for both the UI and the API. */
function localConsole(args: readonly string[], env: NodeJS.ProcessEnv): string[] {
  if (args.some((arg) => /^--?daemon-port(?:=|$)/.test(arg))) {
    throw invalid('画面と API は同じポートを使います。--daemon-port を外し、--port だけを指定してください');
  }
  const options = new CommandOptions();
  const ports = options.list('port');
  options.parse(args);
  const port = ports.value[0] ?? '4700';
  if (ports.value.length > 1 || !/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw invalid('--port には 1 から 65535 までの整数を1回だけ指定してください');
  }
  if (env.SACTY_V2_PUBLIC_ORIGIN || env.SACTY_AUTH_MODE) {
    throw invalid('up はローカル専用です。共有用の設定では serve を使ってください');
  }
  return [`-listen=127.0.0.1:${Number(port)}`];
}

async function runRemote(
  name: string,
  args: readonly string[],
  server: string,
  globals: Globals,
  host: Host,
): Promise<void> {
  if (!remoteCommands.has(name)) {
    throw invalid(
      '遠隔 CLI では使えない操作です。画面かサービス側の CLI を使ってください。手元で動かす場合は SACTY_V2_SERVER と -server を外してください',
    );
  }
  const { env, signal, write } = host;
  const client = await RemoteClient.connect({
    server,
    accessRef: globals.accessRef || env.SACTY_V2_ACCESS_REF || '',
    adminRef: globals.adminRef || env.SACTY_V2_ADMIN_REF || '',
    identityRef: env.SACTY_V2_IDENTITY_REF ?? '',
  });
  const service = createRemoteService(client);
  const catalog = (signal: AbortSignal): Promise<Catalog> => client.call('catalog', signal);
  if (name === 'catalog') {
    if (args.length > 0) throw invalid('catalog に引数は指定できません');
    write(formatJson(await catalog(signal)));
    return;
  }
  if (name === 'context') {
    const [guidance = '', ...others] = args;
    if (guidance === '' || others.length > 0) throw invalid('規約名を1つ指定してください');
    write(formatJson(await service.projectContext('', guidance, signal)));
    return;
  }
  await runCommand(name, args, commandContext(globals, host, { service, catalog, remote: true }));
}

function commandContext(
  { json }: Globals,
  { interactive, read, remark, signal, write }: Host,
  place: Pick<CommandContext, 'service' | 'catalog' | 'publishFrom' | 'remote'>,
): CommandContext {
  return { ...place, creator: localCreator, interactive, json, read, remark, signal, write };
}

async function runCommand(name: string, args: readonly string[], context: CommandContext): Promise<void> {
  const command = commands.get(name);
  if (command !== undefined) await command.run(args, context);
  else if (!(await runExtra(name, args, context))) throw unknownCommand(name);
}

/** These programs explain their own options. */
function continuesElsewhere(name: string): boolean {
  return name === 'serve' || name === 'manager' || name === 'bridge';
}

/** With an equals sign, a value can start with a hyphen. */
function given(options: Readonly<Record<string, string>>): string[] {
  return Object.entries(options).flatMap(([name, value]) => (value === '' ? [] : [`-${name}=${value}`]));
}

function unknownCommand(name: string): Error {
  return invalid(`コマンド ${name} はありません。sacty-v2 help を参照してください`);
}

function retiredSettings(): Error {
  return invalid(
    'DB だけで設定を管理する方式（settings、-managed、SACTY_V2_SETTINGS=database）は廃止しました。設定は YAML ファイルにして Git で管理し、サービス側の -config で指定してください',
  );
}
