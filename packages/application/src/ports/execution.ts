import { ManagerErrorCode, type Factory, type Publisher } from '@sacty/contracts/backend';
import type { Backend, Environment } from '@sacty/contracts/config';
import { StoreError } from '@sacty/contracts/store';
import type { EnvironmentImage } from '@sacty/contracts/task';

import { ApplicationError } from '../errors.js';

export interface Execution {
  /** Every method of the backend rejects with a ManagerErrorCode as the `code`. */
  open: Factory;
  /** Throws if this kind of backend cannot publish. */
  publisher(backend: Backend): Publisher;
}

export interface Images {
  /** Replaces a name with the content it refers to now. It never pulls or builds. */
  resolve(backend: Backend, environment: Environment, signal?: AbortSignal): Promise<EnvironmentImage>;
}

const codes: ReadonlySet<unknown> = new Set(Object.values(ManagerErrorCode));

/**
 * The cause that a backend states. Its message can then be shown. Only
 * `unavailable` is worth another attempt. Undefined for any other error.
 */
export function executionCode(error: unknown): ManagerErrorCode | undefined {
  // The same words have another meaning in the store and in the application.
  if (error instanceof StoreError || error instanceof ApplicationError) return undefined;
  if (!(error instanceof Error) || !('code' in error) || !codes.has(error.code)) return undefined;
  return error.code as ManagerErrorCode;
}

/**
 * Whether the backend has not sent the data because of its size. A receiver that
 * refuses it for the same reason only answers `invalid`, so this stays false.
 */
export function exceedsTransfer(error: unknown): boolean {
  return error instanceof Error && 'oversized' in error && error.oversized === true;
}
