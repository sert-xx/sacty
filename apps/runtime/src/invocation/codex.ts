import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';
import { commandProblem } from '@sacty/domain/job/prohibitions';

import { requestSchema } from '../prompt.js';
import { ProhibitionError } from './prohibitions.js';
import { helperCommand, helperServer, type Launch, runtimeBinary, type Start, wireName } from './provider.js';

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
  'shell_environment_policy.exclude=["*API_KEY*","*TOKEN*","*SECRET*","*CREDENTIAL*"]',
];

/** Everything that could run a command. */
const shellFeatures = ['shell_tool', 'unified_exec', 'shell_snapshot'];

interface Connection {
  env: Record<string, string>;
  settings: string[];
}

export async function codex(start: Start): Promise<Launch> {
  const { access, agent, consulting, credential, helpers, home, prohibitions, request } = start;
  const { complete, lookup } = access;
  const { model = '', reasoning_effort: effort } = agent;
  // Without a shell there is nothing to refuse.
  const forbidden = complete ? [] : prohibitions.commands;
  const problem = forbidden.map(commandProblem).find((text) => text !== undefined);
  if (problem !== undefined) throw new ProhibitionError(problem);
  // The CLI also installs command aliases here, so it is not the directory for
  // temporary files.
  const directory = join(home, 'codex');
  await mkdir(directory, { mode: 0o700 });
  if (forbidden.length > 0) await writeRules(directory, forbidden);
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
  settings.unshift(...isolation);
  if (lookup !== undefined) settings.push(server(wireName, [lookup.mode, lookup.index], lookup.required));
  // A helper that is missing without notice could be replaced by a guess.
  if (helpers !== undefined) settings.push(server(helperServer, [helperCommand, helpers], true));
  if (effort !== undefined) settings.push(`model_reasoning_effort=${quoted(effort)}`);
  args.push(...settings.flatMap((setting) => ['-c', setting]));
  if (model !== '') args.push('--model', model);
  args.push('--', '-');
  return { args, env: { CODEX_HOME: directory, ...env }, last };
}

/**
 * The CLI refuses the direct call of these commands. A nested shell, a variable,
 * a redirection or a script gets around it. The file is written anew, because
 * the one of a project can also hold permissions. The CLI does not start with a
 * file that it cannot read. A command is plain here, so JSON is valid Starlark.
 */
async function writeRules(directory: string, commands: readonly string[][]): Promise<void> {
  const rules = commands.map(
    (command) => `prefix_rule(pattern = ${JSON.stringify(command)}, decision = "forbidden")\n`,
  );
  const folder = join(directory, 'rules');
  await mkdir(folder, { mode: 0o700 });
  await writeFile(join(folder, 'prohibitions.rules'), rules.join(''), privateFile);
}

async function connect(credential: Credential, directory: string): Promise<Connection> {
  const { base_url: url = '', mode, region = '', value } = credential;
  switch (mode) {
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
