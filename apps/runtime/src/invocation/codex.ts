import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';

import { requestSchema } from '../prompt.js';
import { type Launch, type Lookup, runtimeBinary, type Start, wireName } from './provider.js';

/** Matches one of the patterns that hide a variable from the commands of the model. */
const compatibleKey = 'SACTY_PROVIDER_API_KEY';
const bedrockKey = 'AWS_BEARER_TOKEN_BEDROCK';

const privateFile = { flag: 'wx', mode: 0o600 };

const isolation = [
  'approval_policy="never"',
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  'features.multi_agent=false',
  'features.goals=false',
  'shell_environment_policy.exclude=["*API_KEY*","*TOKEN*","*SECRET*","*CREDENTIAL*"]',
];

/** Everything that could run a command. */
const shellFeatures = ['shell_tool', 'unified_exec', 'shell_snapshot'];

interface Connection {
  env: Record<string, string>;
  settings: string[];
}

export async function codex({ access, agent, consulting, credential, home, request }: Start): Promise<Launch> {
  const { complete, lookup } = access;
  const { model = '', reasoning_effort: effort } = agent;
  // The CLI also installs command aliases here, so it is not the directory for
  // temporary files.
  const directory = join(home, 'codex');
  await mkdir(directory, { mode: 0o700 });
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
  if (lookup !== undefined) settings.push(lookupServer(lookup));
  if (effort !== undefined) settings.push(`model_reasoning_effort=${quoted(effort)}`);
  args.push(...settings.flatMap((setting) => ['-c', setting]));
  if (model !== '') args.push('--model', model);
  args.push('--', '-');
  return { args, env: { CODEX_HOME: directory, ...env }, last };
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

function lookupServer({ index, mode, required }: Lookup): string {
  const args = JSON.stringify([mode, index]);
  return `mcp_servers.${wireName}={command=${quoted(runtimeBinary)},args=${args},required=${required},default_tools_approval_mode="approve"}`;
}

/** The settings are TOML, where a JSON string is a valid basic string. */
function quoted(text: string): string {
  return JSON.stringify(text);
}
