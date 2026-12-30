import { lstatSync } from 'node:fs';
import { join } from 'node:path';

const maxToken = 4096;
const tokenPattern = /^[A-Za-z0-9_.-]+$/;

/** Accepts only the exact encoding of a token. Returns undefined for the rest. */
export function decodeToken(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > Math.ceil(maxToken / 3) * 4) return undefined;
  const data = Buffer.from(value, 'base64');
  try {
    if (data.length > maxToken || data.toString('base64') !== value) return undefined;
    const token = data.toString('latin1').trim();
    return tokenPattern.test(token) ? token : undefined;
  } finally {
    data.fill(0);
  }
}

/**
 * Whether the login that was lent for the source is gone for good. Until then no
 * worker may start, because everything in this environment could read it.
 */
export function loginSealed(directory: string): boolean {
  const options = { throwIfNoEntry: false } as const;
  try {
    const login = lstatSync(join(directory, 'hosts.yml'), options);
    const marker = lstatSync(join(directory, 'sealed'), options);
    return login === undefined && marker?.isFile() === true;
  } catch {
    return false;
  }
}
