/**
 * Publishes reviewed text to one page that the operator registered. The text
 * never selects a destination and never becomes markup.
 */
import type { Pages } from '@sacty/application/ports';
import { destination, pageId, validatePageTarget } from '@sacty/config/load';
import type { Secrets } from '@sacty/config/secrets';
import type { PageTarget } from '@sacty/contracts/config';
import { digest, sha256 } from '@sacty/contracts/digest';
import type { Page } from '@sacty/contracts/policy';
import type { PageReceipt, PreparedPage } from '@sacty/contracts/task';
import { validatePage } from '@sacty/domain/policy';

import { connect, pageOrigin } from './pages/client.js';
import { confluencePage } from './pages/confluence.js';
import { PageError } from './pages/error.js';
import { notionPage } from './pages/notion.js';
import type { PageService, Snapshot } from './pages/service.js';

export { PageError } from './pages/error.js';
export type { PageFailure } from './pages/error.js';

const editionPattern = /^[0-9a-f]{20}$/;

/** Reads a secret only to contact a real service, never for a preview or a mock. */
export function createPages(secrets: Secrets, openClient: typeof connect = connect): Pages {
  /** Connects only if the target would still produce exactly this preparation. */
  async function open(target: PageTarget, page: PreparedPage, signal?: AbortSignal): Promise<PageService> {
    if (!current(target, page)) throw new PageError('changed');
    const client = await openClient(target, secrets, signal);
    return page.provider === 'notion' ? notionPage(client, page) : confluencePage(client, page);
  }

  return {
    destination,
    pageId,
    prepare,
    async apply(target, page, signal) {
      return publish(await open(target, page, signal), page);
    },
    async restored(target, page, signal) {
      const previous = page.previous;
      if (page.provider !== 'confluence' || !previous || page.action !== 'verify')
        throw new PageError('changed');
      const service = await open(target, page, signal);
      const found = await service.read(previous.id);
      if (
        !service.checkDraft ||
        Number(found.version) < Number(previous.version) ||
        !Number.isSafeInteger(Number(found.version) + 1) ||
        sha256(found.body) !== previous.body_hash
      )
        throw new PageError('changed');
      await service.checkDraft(previous.id, found);
      return { ...previous, version: found.version };
    },
    async reconcile(target, page, id, signal) {
      const known = reportedId(page, id);
      if (known === undefined) throw new PageError('unknown');
      return confirm(await open(target, page, signal), page, known);
    },
    async confirmUnwritten(target, page, id, signal) {
      const known = reportedId(page, id);
      if (id !== '' && known === undefined) throw new PageError('unknown');
      return inspect(await open(target, page, signal), page, known);
    },
  };
}

function prepare(
  target: PageTarget,
  text: Page,
  previous: PageReceipt | undefined,
  seed: string,
): PreparedPage {
  validatePageTarget(target);
  validatePage(text);
  const document: Page = {
    title: target.title,
    intro: text.intro.trim(),
    sections: text.sections.map(({ heading, paragraphs }) => ({
      heading: heading.trim(),
      paragraphs: paragraphs.map((paragraph) => paragraph.trim()),
    })),
  };
  const textHash = digest(document);
  const page: PreparedPage = {
    action: 'create',
    provider: target.provider,
    origin: pageOrigin(target),
    parent: pageId(target, target.parent),
    document,
    edition: digest([seed, destination(target), textHash]).slice(0, 20),
  };
  if (target.space !== '') page.space = target.space;
  if (target.mock_url !== '') page.mock = true;
  if (previous === undefined) return page;

  if (!usable(previous, page)) throw new PageError('changed');
  page.previous = previous;
  page.action = 'update';
  if (previous.text_hash === textHash) {
    page.action = 'verify';
    page.edition = previous.edition;
  }
  return page;
}

function current(target: PageTarget, page: PreparedPage): boolean {
  // A preview carries more fields, which do not matter here.
  const { action, provider, origin, parent, space, mock, document, edition, previous } = page;
  const given = { action, provider, origin, parent, space, mock, document, edition, previous };
  try {
    const expected = { ...prepare(target, document, previous, ''), edition };
    return editionPattern.test(edition) && digest(expected) === digest(given);
  } catch {
    return false;
  }
}

/** Writes at most once, and only if the page is still the one in the previous receipt. */
async function publish(service: PageService, page: PreparedPage): Promise<PageReceipt> {
  const { action, previous } = page;
  const found = previous && (await service.read(previous.id));
  if (previous !== undefined && found !== undefined) {
    if (!unchanged(found, previous)) throw new PageError('changed');
    await service.checkDraft?.(previous.id, found);
    if (action === 'verify') return previous;
  }

  let id: string | undefined;
  try {
    id = reportedId(page, await service.write(found));
    if (id !== undefined) return await confirm(service, page, id);
  } catch (error) {
    // Once the service reported a page, no later failure can rule out a write.
    const conclusive = id === undefined && error instanceof PageError && error.code !== 'unknown';
    if (conclusive) throw error;
  }
  throw new PageError('unknown', id ?? previous?.id);
}

async function confirm(service: PageService, page: PreparedPage, id: string): Promise<PageReceipt> {
  const found = await service.read(id);
  if (!service.matches(found)) throw new PageError('unknown', id);
  return {
    id,
    version: found.version,
    url: service.link(id),
    edition: page.edition,
    text_hash: digest(page.document),
    body_hash: sha256(found.body),
  };
}

/**
 * Fails if the prepared write may have arrived. A page that somebody else has
 * changed is no such trace, and no later write replaces it either.
 */
async function inspect(
  service: PageService,
  page: PreparedPage,
  id: string | undefined,
): Promise<{ changed: boolean }> {
  const { edition, previous } = page;
  if (previous === undefined) {
    if (await service.created(id)) throw new PageError('unknown', id);
    return { changed: false };
  }
  const found = await service.read(previous.id);
  // Only this write carries the edition, so it also shows on a result that was edited since.
  if (found.body.includes(edition)) throw new PageError('unknown', previous.id);
  return { changed: !unchanged(found, previous) };
}

function unchanged(found: Snapshot, previous: PageReceipt): boolean {
  return found.version === previous.version && sha256(found.body) === previous.body_hash;
}

/** The normal form of an ID, if the prepared write can have produced that page. */
function reportedId(page: PreparedPage, value: unknown): string | undefined {
  const id = typeof value === 'string' ? pageId(page, value) : '';
  const { parent, previous } = page;
  if (id === '' || id === parent || (previous !== undefined && previous.id !== id)) return undefined;
  return id;
}

/** A damaged receipt must not lead to an update or to a second page. */
function usable(receipt: PageReceipt, { provider, parent }: PreparedPage): boolean {
  const { id, version, edition, body_hash: bodyHash } = receipt;
  const known = id !== '' && id !== parent && pageId({ provider }, id) === id;
  const numbered = /^[1-9][0-9]*$/.test(version) && Number.isSafeInteger(Number(version) + 1);
  const versioned = provider === 'notion' ? version !== '' : numbered;
  return known && versioned && editionPattern.test(edition) && bodyHash !== '';
}
