/** Sizes in bytes. The head is kept as written, the rest holds the latest output. */
export const windowSize = 12_000;
export const headSize = 5_000;

const gap = Buffer.from('\n…\n');
/** What remains of the head once the gap has to be marked. */
export const shownHead = headSize - gap.length;

/**
 * Keeps the start of a log and its most recent output in a fixed amount of
 * memory. The start names the failing part, and the end usually has the totals.
 */
export class CheckLog {
  readonly #data = Buffer.alloc(windowSize);
  #next = 0;
  #truncated = false;

  get truncated(): boolean {
    return this.#truncated;
  }

  write(chunk: Uint8Array): void {
    let rest = chunk;
    while (rest.length > 0) {
      if (this.#next === windowSize) {
        this.#next = headSize;
        this.#truncated = true;
      }
      const part = rest.subarray(0, windowSize - this.#next);
      this.#data.set(part, this.#next);
      this.#next += part.length;
      rest = rest.subarray(part.length);
    }
  }

  /** Never longer than the window, whatever bytes were written. */
  text(): string {
    if (!this.#truncated) return readable(this.#data.subarray(0, this.#next));
    return readable(
      Buffer.concat([
        this.#data.subarray(0, shownHead),
        gap,
        this.#data.subarray(this.#next),
        this.#data.subarray(headSize, this.#next),
      ]),
    );
  }
}

/** The usual replacement character takes three bytes for each invalid one. */
function readable(data: Buffer): string {
  return data
    .toString()
    .replace(/\uFFFD+/g, '?')
    .trim();
}
