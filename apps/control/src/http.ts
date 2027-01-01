import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';

import type { ConsoleService } from '@sacty/application/service';

import { findPage, loadPages } from './http/pages.js';
import { empty, failure, RequestError, send, wrongMethod } from './http/reply.js';
import type { Reply } from './http/reply.js';
import { checkActor, parseTarget } from './http/request.js';
import { createRouter } from './http/router.js';
import { createRoutes } from './http/routes.js';
import type { Gate } from './identity.js';

export interface HandlerOptions {
  service: ConsoleService;
  gate: Gate;
  /** The directory of the exported console. It is read once, at the start. */
  webRoot: string;
  /** Whether new work can be accepted. It only decides the answer to the platform. */
  ready?: () => boolean;
}

/**
 * Serves the console and its API. Every decision about a task belongs to the
 * service. Nothing about a request or its failure is logged, because both can
 * contain the text of a person or a secret.
 */
export function createHandler({ service, gate, webRoot, ready }: HandlerOptions): RequestListener {
  const pages = loadPages(webRoot);
  const dispatch = createRouter(createRoutes(service, gate.manage));

  async function answer(request: IncomingMessage, signal: AbortSignal): Promise<Reply> {
    // Needs no login, and therefore tells nothing else.
    if (request.method === 'GET' && request.url === '/readyz') return empty(ready?.() === false ? 503 : 204);

    const { path, query } = parseTarget(request.url);
    if (path !== '/api' && !path.startsWith('/api/')) return page(request, path);

    // The routes match the same undecoded path, so none can escape this choice.
    const creator = path.startsWith('/api/admin/')
      ? gate.authenticateAdmin(request)
      : gate.authenticate(request);
    checkActor(request, creator);
    return dispatch(path, { request, query, creator, signal });
  }

  function page(request: IncomingMessage, path: string): Reply {
    gate.page(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') return wrongMethod(['GET']);
    const found = findPage(pages, path);
    if (found === undefined) throw new RequestError(404, 'ページが見つかりません');
    return found;
  }

  async function reply(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const connection = new AbortController();
    response.once('close', () => {
      if (!response.writableFinished) connection.abort();
    });
    let result: Reply;
    try {
      result = await answer(request, connection.signal);
    } catch (error) {
      result = failure(error);
    }
    if (!response.destroyed) send(response, result);
  }

  return (request, response) => void reply(request, response);
}
