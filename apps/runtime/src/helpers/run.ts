import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Files } from '@sacty/contracts/worktree';
import { ProcessError, run } from '@sacty/system/process';
import { materialize } from '@sacty/system/worktree';

import { remove } from '../execute/area.js';
import { baseEnv } from '../invocation/environment.js';

export { programs } from '@sacty/domain/job/programs';

/** Less than a client waits for a reply. Otherwise it would give up before the reason arrives. */
const helperSeconds = 50;
/** The part of the output that is shown, in bytes. */
export const maxOutput = 32 * 1024;
const maxDiagnosis = 4 * 1024;

export interface HelperRun {
  /** The path in the pack. */
  path: string;
  args: string[];
  exit: number;
  /** The standard output, exactly as the agent has seen it. */
  output: string;
  truncated: boolean;
}

/** The message is shown to the agent. */
export class HelperError extends Error {}

/**
 * Runs one program of the pack in a new copy of the pack, which is removed
 * afterwards. So neither the agent nor an earlier run can have changed it, and
 * its relative paths lead to the other files of the skills.
 *
 * This is not a sandbox. The program has the user, the network and the readable
 * files of this process, so the pack has to come from a trusted repository.
 */
export async function runHelper(
  pack: Files,
  path: string,
  args: string[],
  signal: AbortSignal,
): Promise<{ run: HelperRun; diagnosis: string }> {
  const root = await mkdtemp(join(tmpdir(), 'sacty-helper-'));
  try {
    const [guide, home, tmp] = ['guide', 'home', 'tmp'].map((name) => join(root, name));
    await materialize(guide, pack);
    await mkdir(home, { mode: 0o700 });
    await mkdir(tmp, { mode: 0o700 });
    // The instructions of a skill name its files relative to its own folder.
    const cwd = join(guide, ...path.split('/').slice(0, 2));
    const {
      stdout,
      stderr,
      code,
      truncated = false,
    } = await run(join(guide, path), args, {
      cwd,
      // The environment of this process can hold the login of the CLI.
      env: baseEnv(home, tmp),
      signal,
      timeoutMs: helperSeconds * 1000,
      maxBytes: maxOutput,
      overflow: 'truncate',
    });
    const output = decode(stdout, truncated);
    const diagnosis = stderr.subarray(0, maxDiagnosis).toString();
    return { run: { path, args, exit: code, output, truncated }, diagnosis };
  } catch (error) {
    throw error instanceof ProcessError ? new HelperError(explain(error)) : error;
  } finally {
    // The home of the attempt contains the copy and is removed as well.
    await remove(root).catch(() => undefined);
  }
}

/** Output that is cut can end within a character, which is then left out. */
function decode(stdout: Buffer, truncated: boolean): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout, { stream: truncated });
  } catch {
    throw new HelperError('The output of the helper is not UTF-8 text, so it cannot be shown.');
  }
}

function explain({ reason }: ProcessError): string {
  switch (reason) {
    case 'start':
      return 'The helper could not start. The program named in its first line may be missing here.';
    case 'timeout':
      return `The helper was stopped after ${helperSeconds} seconds.`;
    case 'incomplete_output':
      return 'The helper left a process behind, so its output may be incomplete.';
    default:
      return 'The helper was interrupted.';
  }
}
