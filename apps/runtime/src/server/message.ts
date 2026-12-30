import type { Readable } from 'node:stream';

import { parseJson } from '@sacty/contracts/json';

/**
 * What a client writes before its input. A server of a single attempt needs it
 * to tell the operations apart. A shared runtime only receives commands.
 */
export const prefixes = { status: 'G', start: 'P', 'runtime-exchange': '' } as const;

export type Operation = keyof typeof prefixes;

export function isOperation(name: string): name is Operation {
  return Object.hasOwn(prefixes, name);
}

/**
 * Reads until the sender has finished. A message can hold a credential, so the
 * returned copy is the only one left in memory.
 */
export function receive(stream: Readable, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) stream.destroy(new Error('データが転送上限を超えています'));
    });
    stream.on('end', () => {
      const message = Buffer.concat(chunks, size);
      for (const chunk of chunks) chunk.fill(0);
      resolve(message);
    });
    stream.on('error', reject);
    stream.on('close', () => {
      reject(new Error('データの途中で接続が切れました'));
    });
  });
}

/** Erases the message, also if it is not valid. */
export function decodeMessage(message: Buffer): unknown {
  try {
    return parseJson(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(message));
  } finally {
    message.fill(0);
  }
}
