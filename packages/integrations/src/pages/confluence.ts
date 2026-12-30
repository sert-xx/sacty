import type { PreparedPage } from '@sacty/contracts/task';

import { field } from './client.js';
import type { PageClient } from './client.js';
import { PageError } from './error.js';
import { editionLabel } from './service.js';
import type { PageService, Snapshot } from './service.js';
import { renderStorage, sameStorage } from './storage.js';

const pages = '/wiki/api/v2/pages';

export function confluencePage(client: PageClient, prepared: PreparedPage): PageService {
  const { origin, parent, space, document, edition, previous } = prepared;
  const { title } = document;
  const storage = renderStorage(document, edition);
  // The service rejects any other number, so a concurrent edit is never lost.
  const version = previous === undefined ? 1 : Number(previous.version) + 1;

  function snapshot(page: unknown, id: string): Snapshot {
    const number = field(page, 'version', 'number');
    const body = field(page, 'body', 'storage', 'value');
    if (
      field(page, 'id') !== id ||
      field(page, 'status') !== 'current' ||
      field(page, 'parentType') !== 'page' ||
      field(page, 'parentId') !== parent ||
      field(page, 'spaceId') !== space ||
      field(page, 'title') !== title ||
      typeof number !== 'number' ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      typeof body !== 'string' ||
      body === ''
    ) {
      throw new PageError('changed');
    }
    return { version: String(number), body };
  }

  async function checkParent(): Promise<void> {
    const found = await client.get(`${pages}/${parent}`);
    if (
      field(found, 'id') !== parent ||
      field(found, 'status') !== 'current' ||
      field(found, 'spaceId') !== space
    ) {
      throw new PageError('changed');
    }
  }

  return {
    async read(id) {
      return snapshot(await client.get(`${pages}/${id}?body-format=storage`), id);
    },
    async checkDraft(id, current) {
      const found = await client.find(`${pages}/${id}?body-format=storage&get-draft=true`);
      if (found === undefined) return;
      // Without a draft, the service may answer with the published page.
      const draft = snapshot(found, id);
      if (draft.version !== current.version || draft.body !== current.body) throw new PageError('changed');
    },
    async write() {
      const content = { status: 'current', title, body: { representation: 'storage', value: storage } };
      const answer =
        previous === undefined
          ? await client.write('POST', pages, { ...content, spaceId: space, parentId: parent })
          : await client.write('PUT', `${pages}/${previous.id}`, {
              ...content,
              id: previous.id,
              version: { number: version, message: editionLabel(edition) },
            });
      return field(answer, 'id');
    },
    matches: (found) => found.version === String(version) && sameStorage(found.body, storage),
    async created(id) {
      if (id !== undefined) {
        const found = await client.get(`${pages}/${id}?body-format=storage`);
        if (field(found, 'status') !== 'trashed') return true;
      }
      // A title is unique within its space, whatever the parent is.
      const query = new URLSearchParams({ 'space-id': space ?? '', title, status: 'current' });
      const results = field(await client.get(`${pages}?${query}`), 'results');
      if (!Array.isArray(results)) throw new PageError('unreadable');
      if (results.length > 0) return true;
      // The listing silently leaves out what the account may not see, so an empty
      // one counts only while the account still sees the place itself.
      await checkParent();
      return false;
    },
    link: (id) => `${origin}/wiki/pages/viewpage.action?pageId=${id}`,
  };
}
