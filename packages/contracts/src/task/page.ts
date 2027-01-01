import type { PageTarget } from '../config.js';
import type { Page } from '../policy.js';

/** The published text and the representation that the service returned for it. */
export interface PageReceipt {
  id: string;
  version: string;
  url: string;
  edition: string;
  text_hash: string;
  body_hash: string;
}

export type PageOperation = 'create' | 'update' | 'verify';

/** One planned write to a registered page. */
export interface PreparedPage {
  action: PageOperation;
  provider: PageTarget['provider'];
  origin: string;
  parent: string;
  space?: string;
  mock?: boolean;
  document: Page;
  /** Shown on the page. Distinguishes it from an unrelated page with the same title. */
  edition: string;
  previous?: PageReceipt;
}

export interface PagePreview extends PreparedPage {
  internal?: boolean;
  target: string;
  ref: string;
  revision: number;
  /** The digest that a publication has to repeat. */
  preview: string;
}

/** Stored before the write, so that a lost response is reconciled and not repeated. */
export interface PendingPage {
  target: string;
  ref: string;
  revision: number;
  preview: string;
  edition: string;
  id?: string;
}

export interface PageResult extends PageReceipt {
  target: string;
  ref: string;
}

/** The stored state of one destination, which every task shares. */
export interface PageLedger {
  project: string;
  /** A registration must never inherit another repository's pages by reusing its name. */
  origin?: string;
  last?: PageReceipt;
  /** The normalized source for a guarded partial update of this dedicated page. */
  document?: Page;
  /** The preview of an unconfirmed write. It blocks any other write. */
  pending?: string;
}

export interface PagePreviewRequest {
  target: string;
}

export interface PagePublishRequest {
  revision: number;
  target: string;
  preview: string;
}

export interface PageReconcileRequest {
  revision: number;
  /** Empty to use the page known from the interrupted write. */
  page_id: string;
}

/** Gives up an unconfirmed write. It never permits another one. */
export interface PageReleaseRequest {
  revision: number;
  /** Repeats the edition of the write that the person has looked for. */
  edition: string;
  /** The person has made sure that nothing is still writing. */
  stopped: boolean;
  /** The person has made sure that no page has the edition, not even a renamed, moved or hidden one. */
  absent: boolean;
}
