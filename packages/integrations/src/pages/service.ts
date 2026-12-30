/** What a service currently shows, in its own representation. */
export interface Snapshot {
  version: string;
  body: string;
}

/** The access to one prepared page. */
export interface PageService {
  /** Fails unless the page still has the registered parent and title. */
  read(id: string): Promise<Snapshot>;
  /** Fails if an update would also publish or discard the draft of a person. */
  checkDraft?(id: string, current: Snapshot): Promise<void>;
  /** Creates the page, or replaces exactly the current one. Returns the reported ID. */
  write(current?: Snapshot): Promise<unknown>;
  /** Whether the page is the result of the prepared write and nothing else. */
  matches(found: Snapshot): boolean;
  /**
   * Whether the place has a page that the prepared creation may have left: the
   * reported one, or any with the title. Fails if that cannot be told. A reported
   * page that is not found, or a place that the account cannot see, tells nothing.
   * False does not rule out a page that is hidden from the account.
   */
  created(id?: string): Promise<boolean>;
  link(id: string): string;
}

/** Shown on the page, so that a person and a reconciliation can recognize it. */
export function editionLabel(edition: string): string {
  return `資料版 ${edition}`;
}
