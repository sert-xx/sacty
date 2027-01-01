import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';

export interface TrackedCalls<T> {
  /** Behaves like the original. */
  target: T;
  /** Waits until no call is running, but not longer than the given time. */
  settle(timeoutMs: number): Promise<void>;
}

/**
 * A call can outlive the connection that asked for it. Its result still has to
 * be recorded, so the store must not be closed while the call is running.
 */
export function trackCalls<T extends object>(original: T): TrackedCalls<T> {
  const running = new Set<Promise<unknown>>();
  const track = (result: Promise<unknown>): void => {
    running.add(result);
    const remove = (): void => void running.delete(result);
    // The caller handles the failure.
    result.then(remove, remove);
  };
  const idle = async (): Promise<void> => {
    while (running.size > 0) {
      await Promise.allSettled(running);
      // One request can make several calls in a row. Let it start the next one.
      await nextTurn();
    }
  };
  return {
    // A proxy of the original itself could not replace the members of a frozen object.
    target: new Proxy<T>(Object.create(original), {
      get(_, name) {
        const member: unknown = Reflect.get(original, name);
        if (typeof member !== 'function') return member;
        return (...args: unknown[]): unknown => {
          const result: unknown = Reflect.apply(member, original, args);
          if (result instanceof Promise) track(result);
          return result;
        };
      },
    }),
    async settle(timeoutMs) {
      const timer = new AbortController();
      const timeout = sleep(timeoutMs, undefined, { signal: timer.signal }).catch(() => undefined);
      await Promise.race([idle(), timeout]);
      timer.abort();
    },
  };
}
