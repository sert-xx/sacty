import { open, rm, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Left free for the files that the agent itself needs to start and answer. */
export const minFree = 8 * 1024 * 1024;

/** Writes a new file that is only read afterwards. Leaves no partial file behind if it fails. */
export async function writeFrozen(path: string, value: unknown, free = 0): Promise<void> {
  const file = await open(path, 'wx', 0o400);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
    } finally {
      await file.close();
    }
    if (free > 0) {
      const { bavail, bsize } = await statfs(dirname(path));
      if (bavail * bsize < free) throw new Error('空き容量が不足しています');
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}
