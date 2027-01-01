import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { TestContext } from 'node:test';

import type { PageTarget } from '@sacty/contracts/config';

export type Provider = PageTarget['provider'];

export const places = {
  confluence: { parent: '42', space: '7', id: '81' },
  notion: {
    parent: '11111111-1111-1111-1111-111111111111',
    space: '',
    id: '22222222-2222-2222-2222-222222222222',
  },
} as const;

export interface StoredPage {
  id: string;
  title: string;
  parent: string;
  body: string;
  version: number;
}

export interface Call {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Closes the connection instead of answering. */
  drop?: boolean;
}

interface ConfluenceWrite {
  title: string;
  body: { value: string };
}

interface NotionCreation {
  properties: { title: { title: [{ text: { content: string } }] } };
  markdown: string;
}

interface NotionUpdate {
  update_content: { content_updates: [{ new_str: string }] };
}

/** Holds one page of one service on this host, and records every request. */
export class Remote {
  readonly provider: Provider;
  readonly calls: Call[] = [];
  url = '';
  page: StoredPage | undefined;
  /** An unpublished edit. Only for Confluence. */
  draft: StoredPage | undefined;
  /** Answers instead of the service, which then does nothing. */
  before: (call: Call) => Reply | undefined = () => undefined;
  /** Changes the answer after the service has done its work. */
  after: (call: Call, reply: Reply) => Reply = (_call, reply) => reply;

  constructor(provider: Provider) {
    this.provider = provider;
  }

  get writes(): Call[] {
    return this.calls.filter(({ method }) => method !== 'GET');
  }

  /** The page exists in every test that uses this. */
  get stored(): StoredPage {
    assert.ok(this.page);
    return this.page;
  }

  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const call: Call = {
      method: request.method ?? '',
      path: request.url ?? '',
      headers: request.headers,
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
    };
    this.calls.push(call);
    const reply = this.before(call) ?? this.after(call, this.#serve(call));
    if (reply.drop === true) {
      request.socket.destroy();
      return;
    }
    response.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json', ...reply.headers });
    response.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}));
  }

  #serve(call: Call): Reply {
    return this.provider === 'notion' ? this.#notion(call) : this.#confluence(call);
  }

  #confluence({ method, path, body }: Call): Reply {
    const { id, parent } = places.confluence;
    if (method === 'GET') {
      const { pathname, searchParams } = new URL(path, this.url);
      if (pathname === '/wiki/api/v2/pages') {
        assert.equal(searchParams.get('space-id'), places.confluence.space);
        const found = this.page?.title === searchParams.get('title') ? [{ id }] : [];
        return { body: { results: found } };
      }
      if (path === `/wiki/api/v2/pages/${parent}`) {
        return { body: { id: parent, status: 'current', spaceId: places.confluence.space } };
      }
      const query = `/wiki/api/v2/pages/${id}?body-format=storage`;
      if (path === query && this.page) return { body: confluenceView(this.page, 'current') };
      if (path === `${query}&get-draft=true` && this.draft) {
        return { body: confluenceView(this.draft, 'draft') };
      }
      return { status: 404 };
    }
    const { title, body: content } = body as ConfluenceWrite;
    const version = (this.page?.version ?? 0) + 1;
    this.page = { id, parent, title, body: content.value, version };
    return { body: { id } };
  }

  #notion({ method, path, body }: Call): Reply {
    const { id, parent } = places.notion;
    if (method === 'POST') {
      const { properties, markdown } = body as NotionCreation;
      const [{ text }] = properties.title.title;
      this.page = { id, parent, title: text.content, body: markdown, version: 1 };
      return { body: { object: 'page', id } };
    }
    if (path.startsWith(`/v1/blocks/${parent}/children?`)) {
      const children = this.page?.parent === parent ? [notionChild(this.page.title)] : [];
      return { body: { results: children, has_more: false, next_cursor: null } };
    }
    if (this.page === undefined) return { status: 404 };
    if (method === 'PATCH') {
      const [{ new_str: text }] = (body as NotionUpdate).update_content.content_updates;
      this.page = { ...this.page, body: text, version: this.page.version + 1 };
      return { body: notionText(this.page) };
    }
    if (path === `/v1/pages/${id}`) return { body: notionView(this.page) };
    if (path === `/v1/pages/${id}/markdown?markdown_version=v2`) return { body: notionText(this.page) };
    return { status: 404 };
  }
}

export async function startRemote(t: TestContext, provider: Provider): Promise<Remote> {
  const remote = new Remote(provider);
  // Advance the monotonic clock on each response, including the 100-page pagination test.
  // The real client still schedules every request. Tests of bursts control the clock separately.
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  const server = createServer((request, response) => {
    now += 1000;
    remote.answer(request, response).catch((error: unknown) => response.destroy(error as Error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  remote.url = `http://127.0.0.1:${address.port}`;
  return remote;
}

export function confluenceView({ id, title, parent, body, version }: StoredPage, status: string): unknown {
  return {
    id,
    status,
    title,
    spaceId: places.confluence.space,
    parentId: parent,
    parentType: 'page',
    version: { number: version },
    body: { storage: { value: body } },
  };
}

function notionView({ id, title, parent, version }: StoredPage): unknown {
  return {
    object: 'page',
    id,
    in_trash: false,
    last_edited_time: new Date(Date.UTC(2026, 0, 1, 0, version)).toISOString(),
    parent: { type: 'page_id', page_id: parent },
    properties: { title: { type: 'title', title: [{ type: 'text', plain_text: title }] } },
  };
}

export function notionChild(title: string): unknown {
  return { object: 'block', type: 'child_page', child_page: { title } };
}

export function notionText({ id, body }: StoredPage): Record<string, unknown> {
  return { object: 'page_markdown', id, markdown: body, truncated: false, unknown_block_ids: [] };
}
