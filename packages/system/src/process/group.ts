import { setTimeout as sleep } from 'node:timers/promises';

const pollMs = 20;
// Time for a command to remove its lock files or stop what it controls.
const terminateMs = 1_000;
const killMs = 1_000;

const active = new Set<ProcessGroup>();

function killActive(): void {
  for (const group of active) group.signal('SIGKILL');
}

/**
 * The processes started by one command, which must have been spawned as the
 * leader of its own group. The system keeps the group's number reserved while a
 * member remains. Once the group was seen empty the number may belong to someone
 * else, so it is never signalled again.
 */
export class ProcessGroup {
  readonly #id: number;
  #alive = true;

  constructor(id: number) {
    this.#id = id;
    // A group in its own session survives this process unless it is stopped.
    if (active.size === 0) process.on('exit', killActive);
    active.add(this);
  }

  /** Returns whether a member remains. 0 only looks. */
  signal(name: NodeJS.Signals | 0): boolean {
    if (!this.#alive) return false;
    try {
      process.kill(-this.#id, name);
    } catch {
      // Either nobody is left, or nobody whom this process may signal.
      this.#alive = false;
    }
    return this.#alive;
  }

  /** Looks often enough that the number cannot be reused between two looks. */
  watch(): NodeJS.Timeout {
    return setInterval(() => this.signal(0), pollMs);
  }

  /** Stops every remaining member. Returns after a bounded time in any case. */
  async end(): Promise<void> {
    if (this.signal('SIGTERM') && !(await this.#emptied(terminateMs))) {
      this.signal('SIGKILL');
      await this.#emptied(killMs);
    }
    active.delete(this);
    if (active.size === 0) process.off('exit', killActive);
  }

  async #emptied(limitMs: number): Promise<boolean> {
    const until = performance.now() + limitMs;
    while (this.signal(0)) {
      if (performance.now() >= until) return false;
      await sleep(pollMs);
    }
    return true;
  }
}
