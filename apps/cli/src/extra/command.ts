import type { Service } from '@sacty/application/service';
import type { Creator } from '@sacty/contracts/task';

export interface ExtraContext {
  service: Service;
  /**
   * Who uses this host, for a new task and for every operation. Never taken from
   * the arguments. A service elsewhere identifies the person itself.
   */
  creator: Creator;
  json: boolean;
  signal: AbortSignal;
  /** Adds no line break. */
  write: (text: string) => void;
  /** The whole standard input, unchanged. Only a command with longer texts gives a limit, in bytes. */
  read: (limit?: number) => Promise<string>;
}

export interface Command {
  usage: string;
  run: (args: readonly string[], context: ExtraContext) => Promise<void>;
}
