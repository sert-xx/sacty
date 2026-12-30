import { join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';

import { guideFiles, requestSchema } from '../prompt.js';
import { type Launch, type Lookup, runtimeBinary, type Start, wireName } from './provider.js';

const defaultTurns = 12;
/** An author also needs turns to edit files. */
const authorTurns = 24;

export async function claude(start: Start): Promise<Launch> {
  const { access, agent, consulting, credential, guide, home, request } = start;
  const { lookup } = access;
  const { max_turns: turns = 0, model = '', reasoning_effort: effort } = agent;
  const authoring = request.stage === 'implement';
  const tools = fileTools(start);
  const args = ['-p', '--output-format', 'json', '--no-session-persistence'];
  args.push('--restricted', '--strict-mcp-config', '--permission-mode', 'dontAsk');
  // An empty list disables every built-in tool. Leaving it out would allow all.
  args.push('--tools', tools.join(','));
  args.push('--max-turns', String(turns || (authoring ? authorTurns : defaultTurns)));
  args.push('--json-schema', requestSchema(request));
  if (lookup !== undefined) {
    args.push('--mcp-config', lookupServer(lookup));
    tools.push(`mcp__${wireName}__lookup`);
  }
  if (tools.length > 0) args.push('--allowedTools', tools.join(','));
  if (consulting) {
    args.push('--setting-sources', '', '--disable-slash-commands');
  } else if (Object.keys(guideFiles(request)).length > 0) {
    args.push('--add-dir', guide);
  }
  if (effort !== undefined) args.push('--effort', effort);
  if (model !== '') args.push('--model', model);
  const env = {
    CLAUDE_CONFIG_DIR: join(home, 'claude'),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    ...connection(credential),
  };
  return { args, env, last: '' };
}

function fileTools({ access: { complete, listed }, request }: Start): string[] {
  const tools: string[] = [];
  if (!complete) tools.push('Read');
  if (!complete && !listed) tools.push('Glob', 'Grep');
  if (request.stage === 'implement') tools.push('Edit', 'Write');
  return tools;
}

function connection({ mode, region = '', value }: Credential): Record<string, string> {
  switch (mode) {
    case 'subscription':
      return { CLAUDE_CODE_OAUTH_TOKEN: value };
    case 'api-key':
      return { ANTHROPIC_API_KEY: value };
    case 'bedrock':
      return { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: region, AWS_BEARER_TOKEN_BEDROCK: value };
    case 'openai-compatible':
      throw new Error('Claude Code では使えない認証方式です');
  }
}

function lookupServer({ index, mode }: Lookup): string {
  const server = { type: 'stdio', command: runtimeBinary, args: [mode, index] };
  return JSON.stringify({ mcpServers: { [wireName]: server } });
}
