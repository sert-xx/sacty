import type { Agent } from '@sacty/contracts/config';
import type { Credential, Request } from '@sacty/contracts/job';
import type { Prohibitions } from '@sacty/domain/job/prohibitions';

import type { LookupMode } from '../sources.js';

/** The command that serves the frozen sources inside the execution image. */
export const runtimeBinary = '/usr/local/bin/sacty-runtime';

/**
 * Names the lookup server and the custom connection in the settings of a CLI.
 * The tool name that a model calls contains it, so the images depend on it.
 */
export const wireName = 'sacty';

/**
 * Starts the approved helpers of the skills. It is a server of its own, so that
 * a prohibition can keep it out completely while the lookup stays.
 */
export const helperServer = 'sacty_helper';
export const helperTool = 'run';
/** The command of the runtime that serves it. */
export const helperCommand = 'helpers';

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
  /** The prompt names every file of the project, so there is nothing to search for in it. */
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
  /** A provider that cannot keep them with the tools of this stage has to throw a ProhibitionError. */
  prohibitions: Prohibitions;
  /** The path of the frozen helpers. Only set if they may be started. */
  helpers?: string | undefined;
}

export interface Launch {
  /** Never contains the credential, because other processes can read arguments. */
  args: string[];
  /** Added to the base environment. */
  env: Record<string, string>;
  /** Name only. The Runtime also checks deliverables against this local credential. */
  runtimeKey?: string | undefined;
  /** Where the CLI writes its answer. Empty if it prints the answer. */
  last: string;
  /** The CLI prints its whole work, and only the end of it is needed. See `RunReader`. */
  streamed?: boolean;
}

/**
 * Whether Claude Code prints its whole work, and not only the report about it.
 * Only that format tells a used up plan from a short rate limit, and only a login
 * has a plan.
 */
export function printsWork(mode: Credential['mode'] | undefined): boolean {
  return mode === 'subscription';
}

/** Prepares one CLI. A provider only differs in this function and in how its output is read. */
export type Provider = (start: Start) => Promise<Launch>;
