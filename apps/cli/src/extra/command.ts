import type { Service } from '@sacty/application/service';
import type { Creator } from '@sacty/contracts/task';

export interface ExtraContext {
  service: Service;
  /** Who starts a new task. Never taken from the arguments. */
  creator: Creator;
  json: boolean;
  signal: AbortSignal;
  /** Adds no line break. */
  write: (text: string) => void;
  /** The whole standard input, unchanged. */
  read: () => Promise<string>;
}

export interface Command {
  usage: string;
  run: (args: readonly string[], context: ExtraContext) => Promise<void>;
}
