import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';
import { coversMcpTool, type Prohibitions } from '@sacty/domain/job/prohibitions';

import { serverName, toolName } from '../api/cli.js';
import { requestSchema, usesGuide } from '../prompt.js';
import { ProhibitionError } from './prohibitions.js';
import {
  helperCommand,
  helperServer,
  helperTool,
  type Launch,
  printsWork,
  runtimeBinary,
  type Start,
  wireName,
} from './provider.js';

const defaultTurns = 12;
/** An author also needs turns to edit files. */
const authorTurns = 24;

export async function claude(start: Start): Promise<Launch> {
  const { access, agent, consulting, credential, guide, helpers, home, prohibitions, request } = start;
  const { lookup } = access;
  const { max_turns: turns = 0, model = '', reasoning_effort: effort } = agent;
  const authoring = request.stage === 'implement';
  const tools = fileTools(start);
  const limits = tools.length > 0 ? limitRules(prohibitions, authoring) : [];
  const streamed = printsWork(credential.mode);
  const args = ['-p', '--output-format', streamed ? 'stream-json' : 'json', '--no-session-persistence'];
  // The CLI does not print this format without it.
  if (streamed) args.push('--verbose');
  args.push('--restricted', '--strict-mcp-config', '--permission-mode', 'dontAsk');
  // An empty list disables every built-in tool. Leaving it out would allow all.
  args.push('--tools', tools.join(','));
  // Service edits also need separate fetch, update and verification calls.
  const editing = authoring || request.input.services?.some((service) => service.write);
  args.push('--max-turns', String(turns || (editing ? authorTurns : defaultTurns)));
  args.push('--json-schema', requestSchema(request));
  const servers: Record<string, object> = {};
  if (request.input.services) {
    if (
      request.context.denials?.some(
        (d) => d.provider === 'claude' && 'rule' in d && coversMcpTool(d.rule, serverName, toolName),
      )
    ) {
      throw new ProhibitionError('外部サービスへの接続に必要な MCP ツールが禁止されています。');
    }
    servers[serverName] = server('api', '--mcp', request.id);
    tools.push('mcp__' + serverName + '__' + toolName);
  }
  if (lookup !== undefined) {
    servers[wireName] = server(lookup.mode, lookup.index);
    tools.push(`mcp__${wireName}__lookup`);
  }
  if (helpers !== undefined) {
    servers[helperServer] = server(helperCommand, helpers);
    tools.push(`mcp__${helperServer}__${helperTool}`);
  }
  if (Object.keys(servers).length > 0) args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
  if (tools.length > 0) args.push('--allowedTools', tools.join(','));
  if (limits.length > 0) {
    // The CLI ignores a file that it cannot parse, without any notice. An author
    // must not be able to change this one.
    if (authoring) limits.push(`Edit(/${home}/**)`);
    const path = join(home, 'limits.json');
    const settings = JSON.stringify({ permissions: { deny: limits } });
    await writeFile(path, settings, { flag: 'wx', mode: 0o400 });
    args.push('--settings', path);
  }
  if (consulting) {
    args.push('--setting-sources', '', '--disable-slash-commands');
  } else if (usesGuide(request)) {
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
  return { args, env, last: '', streamed };
}

function fileTools({ access: { complete, listed }, prohibitions, request }: Start): string[] {
  const authoring = request.stage === 'implement';
  const tools: string[] = [];
  if (!complete) tools.push('Read');
  if (!complete && !listed) tools.push('Glob', 'Grep');
  if (authoring) tools.push('Edit');
  const missing = tools.filter((tool) => prohibitions.tools.has(tool));
  if (missing.length > 0) {
    throw new ProhibitionError(`この工程に必要な道具（${missing.join('、')}）が禁止されています。`);
  }
  const optional: string[] = [];
  // The prompt lists the files of the project, but not those of a packed skill.
  if (!complete && listed && request.context.pack !== undefined) optional.push('Glob', 'Grep');
  // Existing files can still be edited without it.
  if (authoring) optional.push('Write');
  return [...tools, ...optional.filter((tool) => !prohibitions.tools.has(tool))];
}

/**
 * Tells the worker early what it cannot do. Only the forms that were seen to
 * work are used, and nothing relies on them alone. An author must not overwrite
 * what it cannot read either.
 */
function limitRules({ paths }: Prohibitions, authoring: boolean): string[] {
  const rules = paths.flatMap(({ host, segments, tool }) => {
    const root = host ? '//' : './';
    const path = `${segments[0] === '**' && !host ? '' : root}${segments.join('/')}`;
    const covered = segments.at(-1) === '**' ? [path] : [path, `${path}/**`];
    const tools = [...(tool === 'Read' ? ['Read'] : []), ...(authoring ? ['Edit'] : [])];
    return tools.flatMap((name) => covered.map((pattern) => `${name}(${pattern})`));
  });
  return [...new Set(rules)];
}

function connection({ mode, region = '', value }: Credential): Record<string, string> {
  switch (mode) {
    case 'subscription':
      return { CLAUDE_CODE_OAUTH_TOKEN: value };
    case 'api-key':
      return { ANTHROPIC_API_KEY: value };
    case 'bedrock':
      return { CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: region, AWS_BEARER_TOKEN_BEDROCK: value };
    case 'runtime':
    case 'openai-compatible':
      throw new Error('Claude Code では使えない認証方式です');
  }
}

function server(...args: string[]): object {
  return { type: 'stdio', command: runtimeBinary, args };
}
