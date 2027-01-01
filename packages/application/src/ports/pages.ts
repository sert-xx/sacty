import type { PageTarget } from '@sacty/contracts/config';
import type { Page } from '@sacty/contracts/policy';
import type { PageReceipt, PreparedPage } from '@sacty/contracts/task';

/** Publishes reviewed text to one registered page. Links in the text are never followed. */
export interface Pages {
  /** Identifies the page across all tasks. The key of its slot in the store. */
  destination(target: PageTarget): string;
  /** The normal form of an ID. Empty if it cannot belong to this service. */
  pageId(target: PageTarget, id: string): string;
  /** Plans one write. The seed makes the edition on the page unique. */
  prepare(target: PageTarget, document: Page, previous: PageReceipt | undefined, seed: string): PreparedPage;
  /** Attempts at most one write. Store the intention first, then see `unconfirmedWrite`. */
  apply(target: PageTarget, page: PreparedPage, signal?: AbortSignal): Promise<PageReceipt>;
  /** Read an identical restored edition without trusting a new body or permitting a write. */
  restored?(target: PageTarget, page: PreparedPage, signal?: AbortSignal): Promise<PageReceipt>;
  /** Only reads. It rejects unless the page shows exactly the prepared text. */
  reconcile(target: PageTarget, page: PreparedPage, id: string, signal?: AbortSignal): Promise<PageReceipt>;
  /**
   * Only reads. It rejects if the destination shows a trace of the prepared
   * write or cannot be read. An empty ID stands for a page that the service
   * never reported. Tells whether somebody else has changed the previous page.
   * It can miss a page that is hidden from the account or, without an ID, one
   * that was renamed or moved, and an edition that was edited away. A person has
   * to rule these out.
   */
  confirmUnwritten(
    target: PageTarget,
    page: PreparedPage,
    id: string,
    signal?: AbortSignal,
  ): Promise<{ changed: boolean }>;
}

/** The codes with which an adapter states that it has not written the page. */
const unwritten: ReadonlySet<unknown> = new Set(['secret', 'changed', 'unreadable', 'unreachable', 'rejected']);

/**
 * Tells whether a failed `apply` may have written the page, and which one if
 * that is known. Undefined only if the adapter rules it out, because a repeated
 * write could publish the text twice.
 */
export function unconfirmedWrite(error: unknown): { id?: string } | undefined {
  if (!(error instanceof Error)) return {};
  if ('code' in error && unwritten.has(error.code)) return undefined;
  return 'id' in error && typeof error.id === 'string' && error.id !== '' ? { id: error.id } : {};
}
