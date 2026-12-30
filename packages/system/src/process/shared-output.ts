import { execFile } from 'node:child_process';
import { closeSync, constants, openSync, read } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';

import { ProcessError } from './error.js';

const chunkBytes = 64 * 1024;
const maxRetryMs = 20;

export interface SharedOutput {
  reader: Readable;
  /** To be inherited by the command. The caller closes its own copy. */
  writer: number;
}

/**
 * Reads a named pipe that was opened with O_NONBLOCK, and owns its descriptor.
 * It asks again while the pipe is empty instead of waiting for an event: macOS
 * does not reliably report that the last writer has gone, but a read always
 * tells an empty pipe from an ended one.
 */
class PipeReader extends Readable {
  readonly #fd: number;
  readonly #buffer = Buffer.allocUnsafe(chunkBytes);
  #retry: NodeJS.Timeout | undefined;
  #retryMs = 0;
  #reading = false;
  #release: (() => void) | undefined;

  constructor(fd: number) {
    super();
    this.#fd = fd;
  }

  override _read(): void {
    this.#reading = true;
    read(this.#fd, this.#buffer, 0, chunkBytes, null, (error, size) => {
      this.#reading = false;
      if (this.#release) {
        this.#release();
      } else if (error?.code === 'EAGAIN') {
        // Short at first, so that a busy command is not slowed down.
        this.#retryMs = Math.min(this.#retryMs + 1, maxRetryMs);
        this.#retry = setTimeout(() => this._read(), this.#retryMs);
      } else if (error) {
        this.destroy(error);
      } else {
        this.#retryMs = 0;
        this.push(size === 0 ? null : Buffer.from(this.#buffer.subarray(0, size)));
      }
    });
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    clearTimeout(this.#retry);
    const release = (): void => {
      closeSync(this.#fd);
      callback(error);
    };
    // Another file could get the number while a read still uses it.
    if (this.#reading) this.#release = release;
    else release();
  }
}

/**
 * One pipe for both stdout and stderr, as separate ones lose the order between
 * them. The default pipes of Node.js are sockets, which also prevent a script
 * from opening /dev/stderr on Linux.
 */
export async function openSharedOutput(): Promise<SharedOutput> {
  try {
    const dir = await mkdtemp(join(tmpdir(), 'sacty-output-'));
    try {
      return await openPipe(join(dir, 'output'));
    } finally {
      // The open descriptors do not need the name.
      await rm(dir, { recursive: true, force: true });
    }
  } catch {
    throw new ProcessError('start');
  }
}

async function openPipe(path: string): Promise<SharedOutput> {
  await promisify(execFile)('mkfifo', [path], { timeout: 5_000 });
  // Opening the writer first would block until a reader appears.
  const source = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const writer = openSync(path, constants.O_WRONLY);
    return { reader: new PipeReader(source), writer };
  } catch (error) {
    closeSync(source);
    throw error;
  }
}
