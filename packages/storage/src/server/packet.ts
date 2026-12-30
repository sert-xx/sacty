import { StoreError } from '@sacty/contracts/store';

import type { Value } from '../sql.js';

const mebibyte = 1024 * 1024;

/**
 * Room for the headers that the driver adds to a statement and to each of its
 * values, and for numbers. A save has at most nine values and needs less than
 * 256 bytes. The rest is a reserve, so that no detail of the protocol matters.
 */
const headroom = 1024;

/** Servers with the default buffer take this much, so there is no need to ask. */
const unquestioned = 16 * 1024;

/**
 * Finds values that the server would refuse for their size. Once they are sent,
 * the refusal cannot be told from a lost connection, because the server hangs up.
 *
 * Each connection needs its own guard. The server fixes the limit when it opens
 * the connection, and the next one can have another limit.
 */
export class PacketGuard {
  #limit: number | undefined;

  /**
   * Rejects with `too_large` before anything is sent, and with the error of
   * `readLimit` if that fails. `readLimit` has to ask the connection that would
   * send the values.
   */
  async check(values: readonly Value[], readLimit: () => Promise<number>): Promise<void> {
    const size = byteLength(values) + headroom;
    if (size <= unquestioned) return;
    this.#limit ??= await readLimit();
    if (size <= this.#limit) return;
    const needed = Math.ceil(size / mebibyte);
    throw new StoreError(
      'too_large',
      `保存する内容が、通信用の余裕 1 KiB を含めると MySQL の転送上限 ${this.#limit} バイトを超えます。max_allowed_packet には ${needed} MiB 以上が必要です`,
    );
  }
}

function byteLength(values: readonly Value[]): number {
  let size = 0;
  for (const value of values) {
    if (typeof value === 'string') size += Buffer.byteLength(value);
    else if (value instanceof Uint8Array) size += value.byteLength;
  }
  return size;
}
