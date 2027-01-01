/** The local experiment never calls the user's vault. Its only op executable lives in a temporary directory. */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { provision } from '../credential.js';
import { alias } from './fixture.js';

export const reference = 'op://fixture/confluence/token';
export async function withMockVault<T>(action: () => Promise<T>, fail = false): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'sacty-probe-'));
  const before = process.env;
  try {
    const script = `#!/bin/sh
set -eu
test "$#" -eq 3 && test "$1" = read && test "$2" = --no-newline && test "$3" = '${reference}' || exit 1
test "$OP_ACCOUNT" = trial.invalid && test "$OP_SERVICE_ACCOUNT_TOKEN" = test-session || exit 2
${fail ? "echo 'mock-secret-on-stdout'; echo 'mock-error-on-stderr' >&2; exit 3" : "printf '%s' 'e4test-" + randomBytes(24).toString('hex') + "'"}
`;
    await writeFile(join(dir, 'op'), script, { flag: 'wx', mode: 0o700 });
    // Restrict PATH so a missing test command cannot start a real op.
    process.env = {
      PATH: dir,
      HOME: dir,
      OP_ACCOUNT: 'trial.invalid',
      OP_SERVICE_ACCOUNT_TOKEN: 'test-session',
    };
    return await action();
  } finally {
    process.env = before;
    await rm(dir, { recursive: true, force: true });
  }
}

export function provisionFixture(deliver: (input: Uint8Array) => Promise<void>) {
  return withMockVault(() => provision(new Map([[alias, reference]]), alias, deliver));
}
