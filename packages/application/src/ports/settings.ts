import type { Config } from '@sacty/contracts/config';
import type { GitRules } from '@sacty/domain/project';

/** Only for the control process. An API must never return the configuration itself. */
export interface Settings {
  readonly config: Config;
  /** Belongs to this configuration. Without it, no project that a URL registers may proceed. */
  readonly git?: GitRules;
  /** Grows with every change. Zero if the settings are fixed until the next start. */
  readonly revision: number;
}

/**
 * Reads the settings in force. It rejects instead of falling back to an earlier
 * version, which could still contain a permission that has been withdrawn.
 */
export type ReadSettings = (signal?: AbortSignal) => Promise<Settings>;

/** Resolves a value right before its use. Never store it or put it in an event. */
export interface Secrets {
  resolve(ref: string): Promise<string>;
  /** Reads a Codex login. The default one if the path is empty. */
  subscription(authFile: string): Promise<string>;
}
