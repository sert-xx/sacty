import { chmod, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { Files } from '@sacty/contracts/worktree';
import { materialize } from '@sacty/system/worktree';

/** The directories of one attempt. Nothing in them is shared or used again. */
export interface Area {
  source: string;
  home: string;
  /** Only created for a worker that can open files. */
  guide: string;
}

/** The root must be a new directory that only this user can open. */
export async function createArea(root: string, files: Files): Promise<Area> {
  const area = { source: join(root, 'source'), home: join(root, 'home'), guide: join(root, 'guide') };
  await materialize(area.source, files);
  await mkdir(area.home, { mode: 0o700 });
  return area;
}

/** Some tools leave a read-only cache behind. Its directories cannot be emptied as they are. */
export async function remove(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    await unlock(dir);
    await rm(dir, { recursive: true, force: true });
  }
}

async function unlock(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    // A link is not a directory here, so nothing outside is touched.
    if (entry.isDirectory()) await unlock(join(dir, entry.name));
  }
}
