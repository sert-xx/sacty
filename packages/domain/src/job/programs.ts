import type { File, Files } from '@sacty/contracts/worktree';

import { fileData } from './files.js';

/**
 * The paths of everything in a pack that a worker can start, in a stable order.
 * The preview counts and the runtime offers exactly these.
 */
export function programs(pack: Files): string[] {
  const startable = Object.entries(pack).filter(([, file]) => file.executable === true && isProgram(file));
  return startable.map(([path]) => path).sort();
}

/** The system would hand any other file to a shell, whatever it contains. */
export function isProgram(file: File): boolean {
  const start = fileData(file).subarray(0, 4).toString('latin1');
  return start.startsWith('#!') || start === '\x7fELF';
}
