import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const pollMs = 20;
const settleMs = 400;

interface Stat {
  state: string;
  parent: number;
  threads: number;
  /** Together with the process ID this identifies a process. */
  start: string;
}

type Processes = ReadonlyMap<number, Stat>;

export function parseStat(text: string): Stat {
  // The name in parentheses may itself contain spaces and parentheses.
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  if (fields.length < 20) throw new Error('プロセスの情報を読み取れません');
  const [state, parent] = fields;
  const [threads, , start] = fields.slice(17);
  return { state, parent: Number(parent), threads: Number(threads), start };
}

/** Nobody may be left to collect an exit status, so an ended process can stay listed. */
export function ended({ state, threads }: Stat): boolean {
  // The other threads can outlive the first one.
  return (state === 'Z' || state === 'X') && threads <= 1;
}

function vanished(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ESRCH');
}

async function list(root: string): Promise<Processes> {
  const processes = new Map<number, Stat>();
  const names = (await readdir(root)).filter((name) => /^[1-9][0-9]*$/.test(name));
  await Promise.all(
    names.map(async (name) => {
      try {
        const text = await readFile(join(root, name, 'stat'), 'latin1');
        processes.set(Number(name), parseStat(text));
      } catch (error) {
        if (!vanished(error)) throw error;
      }
    }),
  );
  if (processes.size === 0) throw new Error('プロセスの一覧を確認できません');
  return processes;
}

/** A client executed into the container has a parent outside, which is shown as 0. */
function fromOutside(stat: Stat, processes: Processes, initial: Processes): boolean {
  let current: Stat | undefined = stat;
  for (let depth = 0; current !== undefined && depth <= processes.size; depth++) {
    if (current.parent === 0) return true;
    if (initial.has(current.parent)) return false;
    current = processes.get(current.parent);
  }
  return false;
}

function hasResidue(processes: Processes, initial: Processes): boolean {
  for (const [pid, stat] of processes) {
    if (ended(stat) || initial.get(pid)?.start === stat.start) continue;
    if (!fromOutside(stat, processes, initial)) return true;
  }
  return false;
}

export async function trackChildren(root: string): Promise<() => Promise<boolean>> {
  const initial = await list(root);
  return async () => {
    const until = performance.now() + settleMs;
    // A process can hand over to a new one while the list is read. Only two
    // quiet looks in a row count.
    let quiet = 0;
    try {
      for (;;) {
        quiet = hasResidue(await list(root), initial) ? 0 : quiet + 1;
        if (quiet === 2) return true;
        if (performance.now() >= until) return false;
        await sleep(pollMs);
      }
    } catch {
      return false;
    }
  };
}

/**
 * For the runtime container only. Call it once before the first command. The
 * returned check tells whether everything started since then has ended,
 * including what moved to another session. Call that only while no command is
 * running. Being unable to tell counts as not ended.
 *
 * It only reads and never stops a process. A container with a leftover has to be
 * replaced.
 */
export async function watchChildren(): Promise<() => Promise<boolean>> {
  if (process.platform !== 'linux') throw new Error('子プロセスの確認には Linux が必要です');
  return trackChildren('/proc');
}
