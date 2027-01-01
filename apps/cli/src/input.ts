import { addAbortSignal, type Readable } from 'node:stream';

import { invalid } from './extra/arguments.js';

/** The largest text that a command accepts unless it asks for more, in bytes. */
const maxInput = 64 * 1024;

/** Reads a whole text without changing it. The signal also ends the wait for a person who types. */
export async function readText(
  stream: Readable,
  signal: AbortSignal,
  limit: number = maxInput,
): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of addAbortSignal(signal, stream) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw invalid(`標準入力は ${limit / 1024} KiB 以内で指定してください`);
    chunks.push(chunk);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalid('標準入力は UTF-8 の文字で指定してください');
  }
}
