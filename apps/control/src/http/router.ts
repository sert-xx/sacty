import type { IncomingMessage } from 'node:http';

import type { Creator } from '@sacty/contracts/task';

import { RequestError, wrongMethod } from './reply.js';
import type { Reply } from './reply.js';

export interface Call {
  readonly request: IncomingMessage;
  readonly query: URLSearchParams;
  /** The person or the token that was authenticated for this request. */
  readonly creator: Creator;
  /** The variable part of the path. Empty if the route has none. */
  readonly name: string;
  /** Aborts if the client closes the connection before the reply. */
  readonly signal: AbortSignal;
}

export type Handler = (call: Call) => Promise<Reply>;

/** By method and path. One part of the path can be "{}" for a name, an ID or a reference. */
export type Routes = Readonly<Record<`${'GET' | 'POST'} /api/${string}`, Handler>>;

export type Dispatch = (path: string, call: Omit<Call, 'name'>) => Promise<Reply>;

// Covers registered names, task IDs and references such as "task@revision".
const namePattern = /^[A-Za-z0-9_.@-]{1,200}$/;

export function createRouter(routes: Routes): Dispatch {
  const entries = Object.entries(routes).map(([route, handler]) => {
    const [method = '', path = ''] = route.split(' ');
    return { method, expected: path.split('/'), handler };
  });
  return async (path, call) => {
    const parts = path.split('/');
    const found = entries.flatMap(({ method, expected, handler }) => {
      const name = matchPath(expected, parts);
      return name === undefined ? [] : [{ method, name, handler }];
    });
    if (found.length === 0) throw new RequestError(404, '接続先が見つかりません。画面を更新してください');
    const method = call.request.method === 'HEAD' ? 'GET' : call.request.method;
    const match = found.find((entry) => entry.method === method);
    if (match === undefined) return wrongMethod(found.map((entry) => entry.method));
    return match.handler({ ...call, name: match.name });
  };
}

/** Returns the variable part. Fixed parts have to be spelled exactly, without any encoding. */
function matchPath(expected: readonly string[], parts: readonly string[]): string | undefined {
  if (expected.length !== parts.length) return undefined;
  let name = '';
  for (const [index, part] of parts.entries()) {
    if (expected[index] === '{}') {
      name = decodeName(part);
      if (name === '') return undefined;
    } else if (expected[index] !== part) {
      return undefined;
    }
  }
  return name;
}

function decodeName(part: string): string {
  try {
    const name = decodeURIComponent(part);
    return namePattern.test(name) ? name : '';
  } catch {
    return '';
  }
}
