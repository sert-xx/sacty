/**
 * Keeps the first `limit` bytes. Copying into one buffer bounds the memory even
 * when a command writes a byte at a time.
 */
export class Capture {
  readonly #limit: number;
  #data: Buffer = Buffer.alloc(0);
  #size = 0;
  #truncated = false;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  add(chunk: Buffer): void {
    const part = chunk.subarray(0, this.#limit - this.#size);
    if (part.length < chunk.length) this.#truncated = true;
    const size = this.#size + part.length;
    if (size > this.#data.length) {
      const grown = Buffer.alloc(Math.min(this.#limit, Math.max(size, this.#data.length * 2)));
      this.#data.copy(grown, 0, 0, this.#size);
      this.#data = grown;
    }
    part.copy(this.#data, this.#size);
    this.#size = size;
  }

  bytes(): Buffer {
    return this.#data.subarray(0, this.#size);
  }
}
