/**
 * Gives the work a signal that ends with the parent or after the time, and in
 * any case once the work has settled.
 */
export async function limited<T>(
  parent: AbortSignal,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = new AbortController();
  const stop = (): void => {
    limit.abort();
  };
  const timer = setTimeout(stop, ms);
  parent.addEventListener('abort', stop, { once: true });
  if (parent.aborted) stop();
  try {
    return await work(limit.signal);
  } finally {
    clearTimeout(timer);
    parent.removeEventListener('abort', stop);
    stop();
  }
}
