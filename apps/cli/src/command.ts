import type { OperatorService } from '@sacty/bootstrap/start';

import type { ExtraContext } from './extra/command.js';

export interface CommandContext extends ExtraContext {
  /** The service runs elsewhere. Then neither its settings nor its journal can be read here. */
  remote: boolean;
  /** Absent for a service that runs elsewhere, which never learns of a recipient. */
  publishFrom?: OperatorService['publishFrom'];
  /** A person reads the output on a terminal. Otherwise a patch has to stay byte for byte the same. */
  interactive: boolean;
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
