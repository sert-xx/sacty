import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { ended, parseStat } from '../../src/process/children.js';

async function alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    // Where nobody collects orphans, an ended one stays listed.
    if (process.platform !== 'linux') return true;
    return !ended(parseStat(await readFile(`/proc/${pid}/stat`, 'latin1')));
  } catch {
    return false;
  }
}

export function readPid(output: Buffer | string): number {
  const pid = Number(output.toString().trim());
  // Zero and negative numbers would address whole process groups.
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error(`not a process ID: ${output.toString()}`);
  return pid;
}

/** Whether the process ends within a short time. */
export async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (!(await alive(pid))) return true;
    await sleep(20);
  }
  return false;
}
