import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Checked both before listening and before connecting. Anyone who can write to
 * the directory could replace the socket and receive the credentials.
 */
export async function privateSocketDirectory(socket: string): Promise<boolean> {
  try {
    const info = await lstat(dirname(socket));
    return info.isDirectory() && (info.mode & 0o077) === 0 && info.uid === process.geteuid?.();
  } catch {
    return false;
  }
}

/** Never follows a link, which could lead outside the private directory. */
export async function isSocket(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSocket();
  } catch {
    return false;
  }
}
