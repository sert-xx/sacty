import type { Wiki } from '@sacty/application/ports/wiki';
import type { Secrets } from '@sacty/config/secrets';
import { connectWiki, field, type PageClient } from './client.js';
import { PageError } from './error.js';
import { sameStorage } from './storage.js';

const pages = '/wiki/api/v2/pages';
function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d*$/.test(id);
}
function content(value: unknown, id: string) {
  const version = field(value, 'version', 'number'),
    title = field(value, 'title'),
    body = field(value, 'body', 'storage', 'value'),
    space = field(value, 'spaceId');
  if (
    field(value, 'id') !== id ||
    field(value, 'status') !== 'current' ||
    !validId(space) ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof title !== 'string' ||
    typeof body !== 'string'
  )
    throw new PageError('unreadable');
  return { title, body, space, version: String(version) };
}
async function get(client: PageClient, id: string) {
  if (!validId(id)) throw new PageError('unreadable');
  return content(await client.get(pages + '/' + id + '?body-format=storage'), id);
}
function paragraphs(text: string) {
  return text
    .split(/\r?\n/)
    .map(
      (line) => '<p>' + line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</p>',
    )
    .join('');
}
/** Only a unique run of plain paragraphs is replaceable. Preserve unknown markup byte for byte. */
function replace(body: string, before: string, after: string) {
  const needle = paragraphs(before),
    start = body.indexOf(needle);
  if (start < 0 || start !== body.lastIndexOf(needle) || body.includes('<![CDATA[') || body.includes('<!--'))
    throw new PageError('changed');
  return body.slice(0, start) + after + body.slice(start + needle.length);
}

export function createWiki(secrets: Secrets): Wiki {
  return {
    async read(site, id, signal) {
      const { title, body, version } = await get(await connectWiki(site, secrets, signal), id);
      return { title, body, version };
    },
    async apply(site, command, version, signal) {
      const { action, target, text } = command;
      if (action === 'comment' || !site.link_write) throw new PageError('rejected');
      const client = await connectWiki(site, secrets, signal);
      const source = await get(client, target);
      if (version !== undefined && source.version !== version) throw new PageError('changed');
      const create = action === 'create_child';
      if (!create) {
        const draft = await client.find(pages + '/' + target + '?body-format=storage&get-draft=true');
        if (draft !== undefined) {
          const other = content(draft, target);
          if (other.body !== source.body || other.version !== source.version || other.title !== source.title)
            throw new PageError('changed');
        }
      }
      const part = paragraphs(text);
      const value = create
        ? part
        : action === 'append_page'
          ? source.body + part
          : replace(source.body, command.before, part);
      const title = create ? command.title : source.title;
      const number = create ? 1 : Number(source.version) + 1;
      const data = { title, status: 'current', body: { representation: 'storage', value } };
      const response = create
        ? await client.write('POST', pages, { ...data, parentId: target, spaceId: source.space })
        : await client.write('PUT', pages + '/' + target, { ...data, id: target, version: { number } });
      const id = field(response, 'id');
      if (!validId(id) || (create ? id === target : id !== target)) throw new PageError('unknown');
      try {
        const latest = await client.get(pages + '/' + id + '?body-format=storage');
        const got = content(latest, id);
        if (
          got.space !== source.space ||
          got.title !== title ||
          got.version !== String(number) ||
          !sameStorage(got.body, value) ||
          (create && field(latest, 'parentId') !== target)
        )
          throw new PageError('unknown');
      } catch {
        throw new PageError('unknown');
      }
      return site.url + '/wiki/pages/viewpage.action?pageId=' + id;
    },
  };
}
