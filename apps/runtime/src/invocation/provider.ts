import type { Agent } from '@sacty/contracts/config';
import type { Credential, Request } from '@sacty/contracts/job';

import type { LookupMode } from '../sources.js';

/** The command that serves the frozen sources inside the execution image. */
export const runtimeBinary = '/usr/local/bin/sacty-runtime';

/**
 * Names the lookup server and the custom connection in the settings of a CLI.
 * The tool name that a model calls contains it, so the images depend on it.
 */
export const wireName = 'sacty';

export interface Lookup {
  mode: LookupMode;
  /** The path of the frozen text. */
  index: string;
  /** The worker has no other access to its material. */
  required: boolean;
}

/** What a worker can read. */
export interface Access {
  /** Describes the available sources in the prompt. */
  inventory: string;
  /** The prompt and the lookup hold the whole input, so no other tool is needed. */
  complete: boolean;
  /** The prompt names every file, so there is nothing to search for. */
  listed: boolean;
  lookup?: Lookup | undefined;
}

export interface Start {
  request: Request;
  agent: Agent;
  /** Already checked against the provider. */
  credential: Credential;
  /** A private directory of this attempt, outside of the workspace. */
  home: string;
  guide: string;
  /** The stage answers a question and never touches the workspace. */
  consulting: boolean;
  access: Access;
}

export interface Launch {
  /** Never contains the credential, because other processes can read arguments. */
  args: string[];
  /** Added to the base environment. */
  env: Record<string, string>;
  /** Where the CLI writes its answer. Empty if it prints the answer. */
  last: string;
}

/** Prepares one CLI. A provider only differs in this function and in how its output is read. */
export type Provider = (start: Start) => Promise<Launch>;
