/** Runs the actions of one key one after another, in the order of their arrival. */
export class KeyedLock {
  readonly #last = new Map<string, Promise<void>>();

  /** Tells the action whether it had to wait for an earlier one. */
  async run<T>(key: string, action: (waited: boolean) => Promise<T>): Promise<T> {
    const previous = this.#last.get(key);
    const result = (previous ?? Promise.resolve()).then(() => action(previous !== undefined));
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.#last.set(key, settled);
    try {
      return await result;
    } finally {
      if (this.#last.get(key) === settled) this.#last.delete(key);
    }
  }
}
