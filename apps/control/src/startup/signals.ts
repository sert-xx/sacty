import type { EventEmitter } from 'node:events';

const repeatMs = 1_000;

/**
 * The first signal stops the process in order. A later one ends it at once.
 *
 * Ctrl+C reaches every process of the terminal, and a parent process passes it
 * on as well. Such an immediate repetition is not a second decision.
 */
export function stopOnSignals(source: EventEmitter, force: () => void, now = Date.now): AbortSignal {
  const stop = new AbortController();
  let first = 0;
  for (const name of ['SIGINT', 'SIGTERM']) {
    source.on(name, () => {
      if (!stop.signal.aborted) {
        first = now();
        stop.abort();
      } else if (now() - first >= repeatMs) {
        force();
      }
    });
  }
  return stop.signal;
}
