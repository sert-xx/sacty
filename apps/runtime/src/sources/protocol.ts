import { once } from 'node:events';
import type { Writable } from 'node:stream';

import { parseJson } from '@sacty/contracts/json';

import { isRecord } from './query.js';

/** Default for source lookups and small helper calls, in bytes. */
const maxFrame = 64 * 1024;

export interface ToolReply {
  /** Shown to the agent. For an error, it says how to go on. */
  text: string;
  isError: boolean;
}

/** The only tool of a local server. */
export interface Tool {
  name: string;
  /** What a client is told about the tool, apart from its name. */
  definition: object;
  /** Returns undefined for arguments that do not fit the definition. Must not fail. */
  call: (args: unknown) => ToolReply | undefined | Promise<ToolReply | undefined>;
}

type Id = string | number;
type Reply = { id: Id; result: object } | { id: Id | null; error: { code: number; message: string } };

/**
 * Answers the part of the Model Context Protocol that a local tool needs, with
 * one JSON message per line and in the order of the requests.
 */
export async function* replies(
  input: AsyncIterable<Uint8Array>,
  tool: Tool,
  limit = maxFrame,
): AsyncGenerator<string> {
  for await (const frame of frames(input, limit)) {
    const reply = await respond(frame, tool);
    if (reply !== undefined) yield reply;
  }
}

/** Returns undefined for a message that must not be answered. */
export async function respond(frame: string | undefined, tool: Tool): Promise<string | undefined> {
  const reply = frame === undefined ? failure(null, -32600, 'request too large') : await answer(frame, tool);
  return reply && `${JSON.stringify({ jsonrpc: '2.0', ...reply })}\n`;
}

export async function send(output: Writable, reply: string): Promise<void> {
  if (!output.write(reply)) await once(output, 'drain');
}

/** Yields undefined in place of an oversized line, so that later lines still work. */
export async function* frames(
  input: AsyncIterable<Uint8Array>,
  limit = maxFrame,
): AsyncGenerator<string | undefined> {
  let parts: Uint8Array[] = [];
  let size = 0;
  const finish = (): string | undefined => {
    const frame = size > limit ? undefined : Buffer.concat(parts).toString();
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
      if (size > limit) parts = [];
      else parts.push(part);
      if (newline < 0) break;
      yield finish();
      start = newline + 1;
    }
  }
  if (size > 0) yield finish();
}

async function answer(frame: string, tool: Tool): Promise<Reply | undefined> {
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
      return { id, result: { tools: [{ name: tool.name, ...tool.definition }] } };
    case 'tools/call': {
      const called = isRecord(params) && params.name === tool.name && isUnambiguous(frame);
      const reply = called ? await tool.call(params.arguments) : undefined;
      if (reply === undefined) return failure(id, -32602, `invalid ${tool.name}`);
      return { id, result: { isError: reply.isError, content: [{ type: 'text', text: reply.text }] } };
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
