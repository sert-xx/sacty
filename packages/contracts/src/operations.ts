import type { Backend, PageTarget } from './config.js';
import type { Page } from './policy.js';
import type { PageReceipt } from './task.js';

/** One operator-owned action on one resource. Never taken from a request or a project repository. */
export interface Registration {
  project: string;
  project_url?: string;
  backend: string;
  label: string;
  effect: string;
  route: 'standard' | 'external' | 'disabled';
  proxy_image?: string;
  adapter: 'confluence' | 'json-field';
  /** Page target name or the canonical URL of one resource. */
  resource: string;
  field?: string;
  secret?: string;
  values?: string[];
}
export interface OperationChoice {
  connection: string;
  project: string;
  adapter: Registration['adapter'];
  label: string;
  effect: string;
  values?: string[];
  /** Selects the definition shown to the requester, including its destination. */
  binding: string;
}

export interface OperationRequest {
  connection: string;
  binding: string;
  instruction: string;
  intent: 'inspect' | 'suggest' | 'replace';
  /** Exact replacement explicitly specified by the human. */
  value?: string;
  previous?: string;
}

export type OperationDecision =
  | { revision: number; action: 'abandon'; attempt: string; verified: true }
  | { revision: number; action: 'replace'; value: string }
  | { revision: number; action: 'retry' | 'reconcile' | 'cancel' };

export interface Reading {
  version: string;
  value: string;
}

export interface Operation {
  choice: OperationChoice;
  intent: OperationRequest['intent'];
  previous?: string;
  /** Only the dedicated human intake or correction form sets this field. */
  requested?: string;
  step: 'inspect' | 'interpret' | 'question' | 'prepare' | 'pending' | 'retry' | 'done';
  before?: Reading;
  proposed?: string;
  after?: Reading;
  result?: 'read' | 'suggested' | 'applied' | 'unchanged' | 'matched';
  attempt?: { key: string; until: number; destination: string; route: Registration['route'] };
  unresolved?: true;
  notice?: string;
  noticeCode?: OperationNotice;
  /** A human decision bound to the previous value must not be reused over concurrent changes. */
  stale?: boolean;
}

export type OperationNotice =
  OperationFailure | 'changed' | 'edited_page' | 'settling' | 'page' | 'occupied' | 'no_value' | 'choose';
export type OperationFailure =
  'mismatch' | 'not_sent' | 'rejected' | 'denied' | 'conflict' | 'unknown' | 'not_applied';
export type OperationResult =
  | { outcome: OperationFailure }
  | { outcome: 'current' | 'applied' | 'matched'; reading: Reading; receipt?: PageReceipt };

export interface Baseline {
  previous: PageReceipt;
  original: Page;
}

/** The tool receives no credentials. A manager must resolve the name to its own trusted registration. */
export interface Invocation {
  connection: string;
  destination: string;
  route: Registration['route'];
  action: 'inspect' | 'replace' | 'reconcile';
  key: string;
  until: number;
  page?: Baseline;
  before?: Reading;
  value?: string;
}

export interface ExternalOperations {
  operations(signal?: AbortSignal): Promise<OperationChoice[]>;
  startOperation(
    request: OperationRequest,
    key: string,
    by: import('./task.js').Creator,
    signal?: AbortSignal,
  ): Promise<import('./task.js').Task>;
  decideOperation(
    id: string,
    decision: OperationDecision,
    by: import('./task.js').Creator,
    signal?: AbortSignal,
  ): Promise<import('./task.js').Task>;
}

/** An internal (never HTTP) binding between a registration and its provisioned execution environment. */
export interface Location {
  backend: Backend;
  registration: Registration;
  page?: PageTarget;
}
/** Only before any invocation could possibly leave this process. */
export class NotDispatched extends Error {}
export type OperationLauncher = (
  location: Location,
  call: Invocation,
  signal?: AbortSignal,
) => Promise<unknown>;
export interface ToolInput {
  registration: Registration;
  target?: PageTarget;
  call: Invocation;
}
export type Operate = (location: Location, call: Invocation, signal?: AbortSignal) => Promise<OperationResult>;
