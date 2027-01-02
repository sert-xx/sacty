import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';
import { legacyCommands } from '@sacty/domain/job/prohibitions';

import { serverName } from '../api/cli.js';
import { requestSchema } from '../prompt.js';
import { ProhibitionError } from './prohibitions.js';
import { helperCommand, helperServer, type Launch, runtimeBinary, type Start, wireName } from './provider.js';

import { runtimeConnection } from './runtime-connection.js';

/** Matches one of the patterns that hide a variable from the commands of the model. */
const compatibleKey = 'SACTY_PROVIDER_API_KEY';
const bedrockKey = 'AWS_BEARER_TOKEN_BEDROCK';

const privateFile = { flag: 'wx', mode: 0o600 };

const isolation = [
  'approval_policy="never"',
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  // Otherwise the CLI announces skills of its own and of the workspace to the model.
  'skills.include_instructions=false',
  'skills.bundled.enabled=false',
  'features.multi_agent=false',
  // Disabling that feature still leaves some models with tools that start agents.
  'agents.enabled=false',
  // Nobody could answer the CLI. The result of the role is what asks a person.
  'tools.experimental_request_user_input.enabled=false',
  'features.goals=false',
  // On by default. The CLI itself would contact what the account has connected,
  // and its sandbox for commands does not limit that. The servers below stay.
  'features.apps=false',
  'features.plugins=false',
  // Also on by default. It can cost extra, and a patch cannot hold the image.
  'features.image_generation=false',
];

/** Everything that could run a command. */
const shellFeatures = ['shell_tool', 'unified_exec', 'shell_snapshot'];

interface Connection {
  env: Record<string, string>;
  settings: string[];
}

export async function codex(start: Start): Promise<Launch> {
  const { access, agent, consulting, credential, helpers, home, request } = start;
  const { complete, lookup } = access;
  const { model = '', reasoning_effort: effort } = agent;
  // A large observation may need the shell even when the controller expected inline input.
  if (!complete && start.prohibitions.commands.length > 0) throw new ProhibitionError(legacyCommands);
  // Only Sacty-provided credentials need an isolated, disposable CLI home.
  // The schema and answer are always private to this invocation.
  const directory = join(home, 'codex');
  if (credential.mode !== 'runtime') await mkdir(directory, { mode: 0o700 });
  const schema = join(home, 'output-schema.json');
  await writeFile(schema, requestSchema(request), privateFile);
  const last = join(home, 'answer.json');
  const { env, settings } = await connect(credential, directory);

  const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--color', 'never'];
  // The container is the actual boundary. It drops the capabilities that a
  // nested sandbox with write access would need.
  args.push('--sandbox', consulting ? 'read-only' : 'danger-full-access');
  args.push('--output-schema', schema, '--output-last-message', last);
  if (complete) args.push(...shellFeatures.flatMap((feature) => ['--disable', feature]));
  const excluded = ['*API_KEY*', '*TOKEN*', '*SECRET*', '*CREDENTIAL*'];
  const [runtimeKey] = credential.mode === 'runtime' ? connectionKeys(env) : [];
  if (runtimeKey) excluded.push(runtimeKey);
  if (credential.mode === 'runtime') settings.push(`shell_environment_policy.set={HOME=${quoted(home)}}`);
  settings.unshift(...isolation, `shell_environment_policy.exclude=${JSON.stringify(excluded)}`);
  if (request.input.services) settings.push(server(serverName, ['api', '--mcp', request.id], true));
  if (lookup !== undefined) settings.push(server(wireName, [lookup.mode, lookup.index], lookup.required));
  // A helper that is missing without notice could be replaced by a guess.
  if (helpers !== undefined) settings.push(server(helperServer, [helperCommand, helpers], true));
  if (effort !== undefined) settings.push(`model_reasoning_effort=${quoted(effort)}`);
  args.push(...settings.flatMap((setting) => ['-c', setting]));
  if (model !== '') args.push('--model', model);
  args.push('--', '-');
  if (credential.mode !== 'runtime') env.CODEX_HOME = directory;
  return { args, env, last, runtimeKey };
}

function connectionKeys(env: Record<string, string>): string[] {
  return Object.keys(env).filter((name) => name !== 'HOME' && name !== 'CODEX_HOME');
}

async function connect(credential: Credential, directory: string): Promise<Connection> {
  const { base_url: url = '', mode, region = '', value } = credential;
  switch (mode) {
    case 'runtime':
      return { env: await runtimeConnection(process.env), settings: [] };
    case 'subscription':
      await writeFile(join(directory, 'auth.json'), value, privateFile);
      return { env: {}, settings: [] };
    case 'api-key':
      return { env: { CODEX_API_KEY: value }, settings: [] };
    case 'bedrock':
      return {
        env: { AWS_REGION: region, [bedrockKey]: value },
        settings: route(bedrockUrl(credential), bedrockKey),
      };
    case 'openai-compatible':
      return { env: { [compatibleKey]: value }, settings: route(url.replace(/\/+$/, ''), compatibleKey) };
  }
}

function bedrockUrl({ endpoint, mantle_path: path = '', region = '' }: Credential): string {
  if (endpoint === 'mantle') return `https://bedrock-mantle.${region}.api.aws${path || '/openai/v1'}`;
  return `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`;
}

/** Refers to the key by the name of its variable. */
function route(url: string, key: string): string[] {
  return [
    `model_provider=${quoted(wireName)}`,
    `model_providers.${wireName}={name="Sacty",base_url=${quoted(url)},env_key=${quoted(key)},wire_api="responses"}`,
  ];
}

function server(name: string, args: readonly string[], required: boolean): string {
  return `mcp_servers.${name}={command=${quoted(runtimeBinary)},args=${JSON.stringify(args)},required=${required},default_tools_approval_mode="approve"}`;
}

/** The settings are TOML, where a JSON string is a valid basic string. */
function quoted(text: string): string {
  return JSON.stringify(text);
}
