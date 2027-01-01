import type { OperatorService } from '@sacty/bootstrap/start';
import type { Catalog } from '@sacty/contracts/task';

import type { ExtraContext } from './extra/command.js';

export interface CommandContext extends ExtraContext {
  /** The service runs elsewhere. Then neither its settings nor its journal can be read here. */
  remote: boolean;
  /** Only for a service that runs elsewhere. It stands in for the settings, which never leave the service. */
  catalog?: (signal: AbortSignal) => Promise<Catalog>;
  /** Absent for a service that runs elsewhere, which never learns of a recipient. */
  publishFrom?: OperatorService['publishFrom'];
  /** A person reads the output on a terminal. Otherwise a patch has to stay byte for byte the same. */
  interactive: boolean;
  /** Tells something to a person at the terminal, apart from the output. Adds no line break. */
  remark: (text: string) => void;
}

export interface Command {
  usage: string;
  run: (args: readonly string[], context: CommandContext) => Promise<void>;
}

/** The commands that need no service only print. */
export type OutputContext = Pick<CommandContext, 'json' | 'signal' | 'write'>;

export function formatJson(value: unknown): string {
  return `${JSON.stringify(value, undefined, 2)}\n`;
}
