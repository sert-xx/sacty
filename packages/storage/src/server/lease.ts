import { newId } from '@sacty/contracts/digest';
import { StoreError } from '@sacty/contracts/store';

import { run, text, type Script } from '../sql.js';
import type { ServerDriver } from './address.js';
import { clock } from './schema.js';

// In milliseconds. After a renewal has failed, the lease stays valid long
// enough for the holder to notice it before another host can take over.
const duration = 16_000;
const renewalInterval = 4_000;
const renewalTimeout = 4_000;
const claimTimeout = 5_000;
const releaseTimeout = 3_000;

/** Executes a script outside a transaction. */
type Execute = <T>(script: Script<T>) => Promise<T>;

/**
 * Runs `work` while this process holds the lease. The holder is unique to the
 * call, not to the host, and only the clock of the server decides about expiry.
 */
export async function holdLease<T>(
  driver: ServerDriver,
  execute: Execute,
  signal: AbortSignal,
  work: (signal: AbortSignal, holder: string) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const holder = newId();
  if (!(await within(claimTimeout, execute(claim(driver, holder))))) throw new StoreError('lease');
  const lost = new AbortController();
  const finished = new AbortController();
  const renewing = keep(finished.signal, () => execute(renew(driver, holder))).catch(() => {
    if (!finished.signal.aborted) lost.abort(new StoreError('lease'));
  });
  try {
    return await work(AbortSignal.any([signal, lost.signal]), holder);
  } finally {
    finished.abort();
    await renewing;
    // If this fails, the lease expires by itself.
    await within(releaseTimeout, execute(release(holder))).catch(() => undefined);
    // Whatever the work reports, its result may be incomplete.
    lost.signal.throwIfAborted();
  }
}

/** Refuses to commit for a holder that has lost the lease, and keeps the lease until the commit. */
export function* requireLease(driver: ServerDriver, holder: string): Script<void> {
  const [row] = (yield* run(`SELECT holder FROM scheduler WHERE id=1 AND expires>${clock[driver]} FOR UPDATE`))
    .rows;
  if (row === undefined || text(row, 'holder') !== holder) throw new StoreError('lease');
}

function* claim(driver: ServerDriver, holder: string): Script<boolean> {
  const now = clock[driver];
  const { changes } = yield* run(
    `UPDATE scheduler SET holder=?,expires=${now}+${duration} WHERE id=1 AND expires<=${now}`,
    holder,
  );
  return changes === 1;
}

function* renew(driver: ServerDriver, holder: string): Script<boolean> {
  const now = clock[driver];
  const { changes } = yield* run(
    `UPDATE scheduler SET expires=${now}+${duration} WHERE id=1 AND holder=? AND expires>${now}`,
    holder,
  );
  return changes === 1;
}

function* release(holder: string): Script<void> {
  yield* run("UPDATE scheduler SET holder='',expires=0 WHERE id=1 AND holder=?", holder);
}

/** Returns once the work has finished, and rejects if a renewal fails. */
async function keep(finished: AbortSignal, renewLease: () => Promise<boolean>): Promise<void> {
  for (;;) {
    await pause(renewalInterval, finished);
    if (finished.aborted) return;
    if (!(await within(renewalTimeout, renewLease()))) throw new StoreError('lease');
  }
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      resolve();
    };
    const timer = setTimeout(end, milliseconds);
    signal.addEventListener('abort', end);
  });
}

async function within<T>(milliseconds: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new StoreError('lease')), milliseconds);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
