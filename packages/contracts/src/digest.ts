import { createHash, randomBytes } from 'node:crypto';

import { canonicalJson } from './json.js';

/** Identifies plain data by its content, whatever the order of its fields. */
export function digest(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** Hashes bytes as they are, and text as UTF-8. */
export function sha256(data: string | Uint8Array): string {
  // UTF-8 would replace unpaired surrogates and give different texts one hash.
  if (typeof data === 'string' && /\p{Surrogate}/u.test(data)) {
    throw new Error('ハッシュの対象に不正な文字があります');
  }
  return createHash('sha256').update(data).digest('hex');
}

/** Returns 128 random bits as 32 hexadecimal digits. */
export function newId(): string {
  return randomBytes(16).toString('hex');
}
