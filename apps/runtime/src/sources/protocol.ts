import { parseJson } from '@sacty/contracts/json';

import { lookup } from './lookup.js';
import {
  type Collection,
  isRecord,
  lookupCandidates,
  LookupError,
  type LookupMode,
  lookupSources,
  parseQuery,
  type Query,
} from './query.js';

const toolName = 'lookup';
/** The size of one request in bytes. A valid query is far smaller. */
const maxFrame = 64 * 1024;

type Id = string | number;
type Reply = { id: Id; result: object } | { id: Id | null; error: { code: number; message: string } };

/**
 * Answers the part of the Model Context Protocol that a local tool needs, with
 * one JSON message per line. It offers no command, network or write access.
 */
export async function* replies(
  input: AsyncIterable<Uint8Array>,
  collection: Collection,
  mode: LookupMode,
): AsyncGenerator<string> {
  for await (const frame of frames(input)) {
    const reply =
      frame === undefined ? failure(null, -32600, 'request too large') : answer(frame, collection, mode);
    if (reply !== undefined) yield `${JSON.stringify({ jsonrpc: '2.0', ...reply })}\n`;
  }
}

/** Yields undefined in place of an oversized line, so that later lines still work. */
async function* frames(input: AsyncIterable<Uint8Array>): AsyncGenerator<string | undefined> {
  let parts: Uint8Array[] = [];
  let size = 0;
  const finish = (): string | undefined => {
    const frame = size > maxFrame ? undefined : Buffer.concat(parts).toString();
    parts = [];
    size = 0;
    return frame;
  };
  for await (const chunk of input) {
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(0x0a, start);
      const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      size += part.length;
      if (size > maxFrame) parts = [];
      else parts.push(part);
      if (newline < 0) break;
      yield finish();
      start = newline + 1;
    }
  }
  if (size > 0) yield finish();
}

function answer(frame: string, collection: Collection, mode: LookupMode): Reply | undefined {
  let message: unknown;
  try {
    message = JSON.parse(frame);
  } catch {
    return undefined;
  }
  if (!isRecord(message)) return undefined;
  const { id, method, params } = message;
  // A notification has no id and must not be answered.
  if (typeof id !== 'string' && typeof id !== 'number') return undefined;
  switch (method) {
    case 'initialize':
      return {
        id,
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'sacty-runtime', version: '1.0' },
        },
      };
    case 'ping':
      return { id, result: {} };
    case 'tools/list':
      return { id, result: { tools: [describeTool(mode)] } };
    case 'tools/call': {
      const query = isUnambiguous(frame) ? parseCall(params) : undefined;
      if (query === undefined) return failure(id, -32602, 'invalid lookup');
      return { id, result: callTool(collection, query, mode) };
    }
    default:
      return failure(id, -32601, 'method not found');
  }
}

function failure(id: Id | null, code: number, message: string): Reply {
  return { id, error: { code, message } };
}

/** A repeated field would otherwise be dropped without notice. */
function isUnambiguous(frame: string): boolean {
  try {
    parseJson(frame);
    return true;
  } catch {
    return false;
  }
}

function parseCall(params: unknown): Query | undefined {
  if (!isRecord(params)) return undefined;
  const { name, arguments: query } = params;
  return name === toolName ? parseQuery(query) : undefined;
}

function callTool(collection: Collection, query: Query, mode: LookupMode): object {
  try {
    return toolResult(lookup(collection, query, mode), false);
  } catch (error) {
    return toolResult(error instanceof LookupError ? error.message : 'lookup failed', true);
  }
}

function toolResult(text: string, isError: boolean): object {
  return { isError, content: [{ type: 'text', text }] };
}

function describeTool(mode: LookupMode): object {
  const basic =
    'Look up approved source text. list filters file names by regular expression, search finds matching lines (optionally in one path), read shows lines at the exact path. Start a pattern with (?i) to ignore case. offset skips that many results or lines. Omit pattern to match all.';
  const related =
    'Prioritize likely examples, callers or tests with related: 1-16 space-separated literal terms in pattern, case insensitive. Combine UI words and identifiers. Ranks by term rarity and name or call matches, not proof. Returns up to two lines per file. offset skips files. Default: 8 files per page.';
  let description = basic;
  let operations = ['list', 'search', 'read'];
  if (mode === lookupCandidates) {
    description = `Stage-start snapshot only. Check current files before acting. ${related}`;
    operations = ['related'];
  } else if (mode !== lookupSources) {
    description = `${related} Narrow read and search with limit (default 30 entries). ${basic}`;
    operations.push('related');
  }
  const limit = {
    type: 'integer',
    minimum: 1,
    description: 'Requested page size. Large replies continue at the returned offset.',
  };
  return {
    name: toolName,
    description,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        operation: { type: 'string', enum: operations },
        path: { type: 'string' },
        pattern: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        ...(mode === lookupSources ? {} : { limit }),
      },
      required: ['operation'],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}
