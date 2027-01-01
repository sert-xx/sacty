/** One registered resource per connection. No forwarding URLs or headers. */
import { destination as publication } from '@sacty/config/load';
import { namePattern } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Page } from '@sacty/contracts/policy';
import type { PageReceipt } from '@sacty/contracts/task';
import { validatePage } from '@sacty/domain/policy';

export const operations = ['inspect', 'replace', 'reconcile'] as const;
export const maxMessage = 64 * 1024;
export type Route = 'standard' | 'external' | 'disabled';
export interface Address {
  connection: string;
  /** A trusted operator's pin, independent of the active transport. */
  site: string;
  space: string;
  parent: string;
  page: string;
  title: string;
}
export interface Description {
  protocol: 1;
  connection: string;
  service: 'confluence';
  destination: string;
  operations: typeof operations;
}
export interface Baseline {
  previous: PageReceipt;
  original: Page;
}
export interface Command {
  action: 'inspect' | 'replace';
  connection: string;
  destination: string;
  base: string;
  intent: string;
  document?: Page;
}
export const failures = [
  'mismatch',
  'not_sent',
  'rejected',
  'denied',
  'conflict',
  'unknown',
  'not_applied',
] as const;
export type Failure = (typeof failures)[number];
export type Outcome = Failure | 'current' | 'applied';
export type Answer = { operation: string } & (
  | { outcome: Failure }
  | { outcome: 'current' | 'applied'; version: string; edition: string; body_hash: string; text_hash: string }
);
export interface Endpoint {
  describe(): Description | Promise<Description>;
  invoke(command: Command, reconcile: boolean): Promise<Answer>;
}

export function exact(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((key) => Object.hasOwn(value, key))
  );
}

export const hash = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const registered = (value: unknown): value is string =>
  typeof value === 'string' && namePattern.test(value);

export function describe({ connection, site, space, parent, page, title }: Address): Description {
  return {
    protocol: 1,
    connection,
    service: 'confluence',
    destination: digest(['confluence', site, space, parent, page, title]),
    operations,
  };
}

export function matches(info: unknown, expected: Description): boolean {
  // This fixed version has exactly these operations. Do not forward unknown server metadata to the model.
  return (
    exact(info, ['protocol', 'connection', 'service', 'destination', 'operations']) &&
    digest(info) === digest(expected)
  );
}

export function revision({ id, version, edition, body_hash, text_hash }: PageReceipt): string {
  return digest([id, version, edition, body_hash, text_hash]);
}

export function checkedDocument(value: unknown): value is Page {
  try {
    validatePage(value);
    return (
      exact(value, ['title', 'intro', 'sections']) &&
      value.title === value.title.trim() &&
      value.intro === value.intro.trim() &&
      value.sections.every(
        (item) =>
          exact(item, ['heading', 'paragraphs']) &&
          item.heading === item.heading.trim() &&
          item.paragraphs.every((line) => line === line.trim()),
      )
    );
  } catch {
    return false;
  }
}

export function isCommand(value: unknown): value is Command {
  const fields = ['action', 'connection', 'destination', 'base', 'intent'];
  const read = exact(value, fields) && value.action === 'inspect';
  if (
    !read &&
    !(exact(value, [...fields, 'document']) && value.action === 'replace' && checkedDocument(value.document))
  )
    return false;
  return registered(value.connection) && hash(value.destination) && hash(value.base) && hash(value.intent);
}

export function failure(command: Command, outcome: Failure): Answer {
  return { operation: digest(command), outcome };
}
export function success(command: Command, receipt: PageReceipt): Answer {
  const { version, edition, body_hash, text_hash } = receipt;
  return {
    operation: digest(command),
    outcome: command.action === 'inspect' ? 'current' : 'applied',
    version,
    edition,
    body_hash,
    text_hash,
  };
}

/** A response can never introduce a URL, a new operation or arbitrary text into an agent's context. */
export function isAnswer(
  value: unknown,
  command: Command,
  previous: PageReceipt,
  reconcile: boolean,
  address: Address,
): value is Answer {
  if (exact(value, ['operation', 'outcome'])) {
    if (value.operation !== digest(command) || !failures.some((code) => code === value.outcome)) return false;
    return value.outcome !== 'not_applied' || reconcile;
  }
  if (
    !exact(value, ['operation', 'outcome', 'version', 'edition', 'body_hash', 'text_hash']) ||
    value.operation !== digest(command) ||
    !hash(value.body_hash) ||
    !hash(value.text_hash) ||
    typeof value.edition !== 'string' ||
    !/^[0-9a-f]{20}$/.test(value.edition)
  )
    return false;
  if (command.action === 'inspect' || command.document === undefined) {
    // Restoring a page increments its version. All hashes, the edition and the identity must still match.
    const version = value.version;
    return (
      typeof version === 'string' &&
      /^[1-9][0-9]*$/.test(version) &&
      Number.isSafeInteger(Number(version) + 1) &&
      Number(version) >= Number(previous.version) &&
      digest(value) === digest(success(command, { ...previous, version }))
    );
  }
  const text = digest(command.document);
  if (text === previous.text_hash) return digest(value) === digest(success(command, previous));
  // Only the publisher knows whether the upstream normalized the markup. The edition,
  // text and exact next version can, however, be checked independently at this end.
  const { site, space, parent, title } = address;
  const mock = site.startsWith('http://127.0.0.1:');
  const selected = publication({
    provider: 'confluence',
    site: mock ? '' : site,
    mock_url: mock ? site : '',
    space,
    parent,
    title,
    email: '',
    secret: '',
  });
  const expected = digest([digest(command), selected, text]).slice(0, 20);
  return (
    value.outcome === 'applied' &&
    value.version === String(Number(previous.version) + 1) &&
    value.text_hash === text &&
    value.edition === expected &&
    value.body_hash !== previous.body_hash
  );
}
