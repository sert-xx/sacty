/** Shared by all tasks and credentials in this process. Use a rolling second, not a calendar second. */
export const requestsPerSecond = 10;
const second = 1000;

type Platform = 'github' | 'jira' | 'notion' | 'confluence' | 'json-field' | 'service';
interface Options {
  signal?: AbortSignal | undefined;
  /** A separate worker may make several requests. Hold its whole allowance until it finishes. */
  reserveUntilDone?: number;
}
interface Job {
  cost: number;
  start(): void;
}
const destinations = new Map<string, Traffic>();

/**
 * Call send synchronously at admission. Waiting for a promise and then starting the request
 * would let delayed continuations spend several seconds of allowance in one burst.
 * Nothing here retries a request or interrupts a write that has already started.
 */
export function outbound<T>(
  platform: Platform,
  address: string,
  send: () => Promise<T>,
  { signal, reserveUntilDone }: Options = {},
): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const cost = reserveUntilDone ?? 1;
  if (!Number.isInteger(cost) || cost < 1 || cost > requestsPerSecond)
    throw new RangeError('Invalid request count');
  // Do not keep a URL path, query, account, repository, or caller-provided connection name.
  const key = platform + ':' + new URL(address).origin;
  let traffic = destinations.get(key);
  if (!traffic) {
    traffic = new Traffic(() => destinations.delete(key));
    destinations.set(key, traffic);
  }
  return traffic.run(send, cost, reserveUntilDone !== undefined, signal);
}

class Traffic {
  readonly #recent: number[] = [];
  readonly #queue = new Set<Job>();
  readonly #idle: () => void;
  #held = 0;
  #draining = false;
  #timer?: NodeJS.Timeout;

  constructor(idle: () => void) {
    this.#idle = idle;
  }

  run<T>(send: () => Promise<T>, cost: number, hold: boolean, signal?: AbortSignal) {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const job = {
      cost,
      start: () => {
        signal?.removeEventListener('abort', cancel);
        if (signal?.aborted) reject(signal.reason);
        else resolve(this.#send(send, cost, hold));
      },
    };
    const cancel = () => {
      if (!this.#queue.delete(job)) return;
      reject(signal?.reason);
      this.#drain();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    this.#queue.add(job);
    this.#drain();
    return promise;
  }

  async #send<T>(send: () => Promise<T>, cost: number, hold: boolean) {
    if (!hold) {
      // Timestamp after the synchronous dispatch, including any setup before
      // fetch/request/spawn, but do not wait for the remote reply.
      try {
        return send();
      } finally {
        this.#recent.push(performance.now());
      }
    }
    this.#held += cost;
    try {
      return await send();
    } finally {
      // The last request could have started just before the reply, even on failure.
      this.#held -= cost;
      this.#recent.push(...Array<number>(cost).fill(performance.now()));
      this.#drain();
    }
  }

  #drain() {
    if (this.#draining) return;
    this.#draining = true;
    clearTimeout(this.#timer);
    const expired = performance.now() - second;
    while (this.#recent.length && this.#recent[0] <= expired) this.#recent.shift();
    for (const job of this.#queue) {
      if (this.#recent.length + this.#held + job.cost > requestsPerSecond) break;
      this.#queue.delete(job);
      job.start();
    }
    this.#draining = false;

    if (this.#recent.length) {
      const wait = Math.ceil(this.#recent[0] + second - performance.now());
      this.#timer = setTimeout(() => this.#drain(), Math.max(1, wait));
      // Expire unused destinations without keeping a short-lived CLI alive.
      if (!this.#queue.size) this.#timer.unref();
    } else if (!this.#held) this.#idle();
  }
}
