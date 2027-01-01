import { pageId } from '@sacty/config/load';
import type { PreparedPage } from '@sacty/contracts/task';

import { field } from './client.js';
import type { PageClient } from './client.js';
import { PageError } from './error.js';
import { renderMarkdown, sameMarkdown } from './markdown.js';
import type { PageService, Snapshot } from './service.js';

const pages = '/v1/pages';
const markdownVersion = 'v2';
/** More children than a parent page for publications has. Ends a listing that never does. */
const maxListings = 100;

export function notionPage(client: PageClient, prepared: PreparedPage): PageService {
  const { origin, parent, mock, document, edition, previous } = prepared;
  const { title } = document;
  const markdown = renderMarkdown(document, edition);

  async function read(id: string): Promise<Snapshot> {
    const page = await client.get(`${pages}/${id}`);
    const edited = field(page, 'last_edited_time');
    if (
      field(page, 'object') !== 'page' ||
      !sameId(field(page, 'id'), id) ||
      field(page, 'in_trash') !== false ||
      field(page, 'parent', 'type') !== 'page_id' ||
      !sameId(field(page, 'parent', 'page_id'), parent) ||
      plainTitle(field(page, 'properties', 'title')) !== title ||
      typeof edited !== 'string' ||
      Number.isNaN(Date.parse(edited))
    ) {
      throw new PageError('changed');
    }
    const content = await client.get(`${pages}/${id}/markdown?markdown_version=${markdownVersion}`);
    const body = completeText(content, id);
    if (body === undefined || hasWarnings(content)) throw new PageError('unreadable');
    return { version: edited, body };
  }

  async function create(): Promise<unknown> {
    const page = await client.write('POST', pages, {
      parent: { type: 'page_id', page_id: parent },
      properties: { title: { type: 'title', title: [{ type: 'text', text: { content: title } }] } },
      markdown_version: markdownVersion,
      markdown,
    });
    return field(page, 'object') === 'page' ? field(page, 'id') : undefined;
  }

  /** The service only replaces the exact previous text, so a concurrent edit is never lost. */
  async function update(id: string, current: Snapshot): Promise<string> {
    const answer = await client.write('PATCH', `${pages}/${id}/markdown`, {
      type: 'update_content',
      markdown_version: markdownVersion,
      update_content: { content_updates: [{ old_str: current.body, new_str: markdown }] },
    });
    const body = completeText(answer, id);
    if (hasWarnings(answer)) {
      // A warning proves neither success nor failure. Both the answer and a
      // new read have to show the previous page.
      const kept = body === current.body && (await unchanged(id, current));
      throw new PageError(kept ? 'rejected' : 'unknown');
    }
    if (body === undefined || !sameMarkdown(body, markdown)) throw new PageError('unknown');
    return id;
  }

  async function unchanged(id: string, current: Snapshot): Promise<boolean> {
    try {
      const found = await read(id);
      return found.version === current.version && found.body === current.body;
    } catch {
      return false;
    }
  }

  /** Whether the parent has a child page with the title. Every child has to be listed to rule it out. */
  async function titled(): Promise<boolean> {
    const query = new URLSearchParams({ page_size: '100' });
    for (let count = 0; count < maxListings; count += 1) {
      const listing = await client.get(`/v1/blocks/${parent}/children?${query}`);
      const blocks = field(listing, 'results');
      if (!Array.isArray(blocks)) break;
      if (blocks.some((block: unknown) => field(block, 'child_page', 'title') === title)) return true;
      if (field(listing, 'has_more') === false) return false;
      const cursor = field(listing, 'next_cursor');
      if (typeof cursor !== 'string' || cursor === '') break;
      query.set('start_cursor', cursor);
    }
    throw new PageError('unreadable');
  }

  return {
    read,
    async write(current) {
      if (previous === undefined) return create();
      if (current === undefined) throw new PageError('changed');
      return update(previous.id, current);
    },
    matches: (found) => sameMarkdown(found.body, markdown),
    async created(id) {
      if (id !== undefined) {
        const found = await client.get(`${pages}/${id}`);
        if (field(found, 'in_trash') !== true) return true;
      }
      return titled();
    },
    link: (id) => (mock === true ? `${origin}/${id}` : `https://www.notion.so/${id.replaceAll('-', '')}`),
  };
}

function sameId(value: unknown, id: string): boolean {
  return typeof value === 'string' && pageId({ provider: 'notion' }, value) === id;
}

/** Undefined if the title contains anything other than text, such as a mention. */
function plainTitle(property: unknown): string | undefined {
  const parts = field(property, 'title');
  if (field(property, 'type') !== 'title' || !Array.isArray(parts)) return undefined;
  let title = '';
  for (const part of parts as readonly unknown[]) {
    const text = field(part, 'plain_text');
    if (field(part, 'type') !== 'text' || typeof text !== 'string') return undefined;
    title += text;
  }
  return title;
}

/** Undefined if the service left out any part of the page. */
function completeText(answer: unknown, id: string): string | undefined {
  const text = field(answer, 'markdown');
  const omitted = field(answer, 'unknown_block_ids');
  const complete =
    field(answer, 'object') === 'page_markdown' &&
    sameId(field(answer, 'id'), id) &&
    field(answer, 'truncated') === false &&
    Array.isArray(omitted) &&
    omitted.length === 0;
  return complete && typeof text === 'string' && text !== '' ? text : undefined;
}

function hasWarnings(answer: unknown): boolean {
  const warnings = field(answer, 'warnings') ?? [];
  return !Array.isArray(warnings) || warnings.length > 0;
}
