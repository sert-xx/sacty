import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { closeSync } from 'node:fs';
import { constants } from 'node:os';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import { Capture } from './process/capture.js';
import { interruption, ProcessError, startError } from './process/error.js';
import { ProcessGroup } from './process/group.js';
import { openSharedOutput } from './process/shared-output.js';

export { watchChildren } from './process/children.js';
export { ProcessError } from './process/error.js';
export type { ProcessFailure } from './process/error.js';

export type OutputName = 'stdout' | 'stderr';

export interface RunOptions {
  cwd?: string | undefined;
  /** The whole environment of the command. Omit to pass on that of this process. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Without it the command reads an empty input instead of waiting for one. */
  input?: string | Uint8Array | undefined;
  signal?: AbortSignal | undefined;
  /** No limit by default. A value that is not positive has already expired. */
  timeoutMs?: number | undefined;
  /** The limit for stdout, 1 MiB by default. */
  maxBytes?: number | undefined;
  /** 'truncate' keeps the first maxBytes and lets the command finish. */
  overflow?: 'error' | 'truncate' | undefined;
  /** Only passes stdout on to onOutput. The result has none of it, and maxBytes does not apply. */
  discard?: boolean | undefined;
  /** Writes stderr into stdout, in the order in which the command wrote them. */
  combined?: boolean | undefined;
  /** Receives all output, including what exceeds a limit. An error it throws stops the command. */
  onOutput?: ((chunk: Buffer, name: OutputName) => void) | undefined;
}

export interface RunResult {
  stdout: Buffer;
  /** For diagnosis only. The first 32 KiB are kept, and more is not an error. */
  stderr: Buffer;
  /** 128 plus the signal number for a command that was ended by a signal. */
  code: number;
  /** Set when stdout, or what onOutput has received of it, is not complete. */
  truncated?: boolean;
}

interface Launched {
  child: ChildProcess;
  group: ProcessGroup;
  outputs: readonly Readable[];
}

const defaultMaxBytes = 1024 * 1024;
const maxStderr = 32 * 1024;
// How long the output of a finished command may stay open.
const drainMs = 2_000;
// A longer timer would fire at once.
const maxTimerMs = 2 ** 31 - 1;

function throwIfInterrupted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw interruption(signal);
}

async function start(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): Promise<{ child: ChildProcess; pid: number }> {
  let child: ChildProcess;
  try {
    child = spawn(command, args, options);
  } catch (error) {
    throw startError(error);
  }
  if (child.pid !== undefined) return { child, pid: child.pid };
  const error = await new Promise<unknown>((resolve) => {
    child.once('error', resolve);
  });
  throw startError(error);
}

async function launch(
  command: string,
  args: readonly string[],
  { cwd, env, input, signal, combined }: RunOptions,
): Promise<Launched> {
  const shared = combined ? await openSharedOutput() : undefined;
  try {
    throwIfInterrupted(signal);
    const output = shared?.writer ?? 'pipe';
    const { child, pid } = await start(command, args, {
      cwd,
      env,
      // A new session has no terminal, so a prompt fails instead of waiting.
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', output, output],
    });
    const outputs: (Readable | null)[] = shared ? [shared.reader] : [child.stdout, child.stderr];
    return { child, group: new ProcessGroup(pid), outputs: outputs.filter((stream) => stream !== null) };
  } catch (error) {
    shared?.reader.destroy();
    throw error;
  } finally {
    // The output ends only when no writer is left.
    if (shared) closeSync(shared.writer);
  }
}

/**
 * Runs a command without a shell and returns once it and its process group are
 * gone. A result means that the command ran, whatever its exit code. Rejects
 * with a ProcessError if it could not start, was interrupted or wrote too much.
 *
 * Processes left in the group are stopped, also when this process exits. One
 * that moved to another session is out of reach; see watchChildren. This process
 * has to turn SIGINT and SIGTERM into an abort or an exit itself.
 */
export async function run(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const { input, signal, timeoutMs, maxBytes = defaultMaxBytes, overflow, discard, onOutput } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError('出力の上限は 0 以上の整数です');
  }
  throwIfInterrupted(signal);
  if (timeoutMs !== undefined && !(timeoutMs > 0)) throw new ProcessError('timeout');

  const { child, group, outputs } = await launch(command, args, options);
  const { promise: interrupted, reject: interrupt } = Promise.withResolvers<never>();
  // It may be rejected while nothing waits for it.
  interrupted.catch(() => undefined);

  const stdout = new Capture(maxBytes);
  const stderr = new Capture(maxStderr);
  const receive = (chunk: Buffer, name: OutputName): void => {
    try {
      onOutput?.(chunk, name);
    } catch (error) {
      interrupt(error);
    }
    if (name === 'stderr') stderr.add(chunk);
    else if (discard !== true) stdout.add(chunk);
    if (stdout.truncated && overflow !== 'truncate') interrupt(new ProcessError('output_limit'));
  };
  const closed = outputs.map((stream) => {
    const name = stream === child.stderr ? 'stderr' : 'stdout';
    stream.on('data', (chunk: Buffer) => {
      receive(chunk, name);
    });
    stream.on('error', () => {
      interrupt(new ProcessError('incomplete_output'));
    });
    return new Promise<void>((resolve) => {
      stream.once('close', resolve);
    });
  });
  const drained = Promise.all(closed).then(() => true);
  const exited = new Promise<number>((resolve) => {
    child.once('exit', (code, name) => {
      // The leader no longer reserves the number, so look before anything else.
      group.signal(0);
      resolve(code ?? 128 + (name === null ? 0 : constants.signals[name]));
    });
  });

  // A command may end without reading its input. Its exit code decides.
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(input);

  let watch: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  if (timeoutMs !== undefined) {
    const expire = (): void => {
      interrupt(new ProcessError('timeout'));
    };
    timer = setTimeout(expire, Math.min(timeoutMs, maxTimerMs));
  }
  const abort = (): void => {
    if (signal) interrupt(interruption(signal));
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();

  try {
    const code = await Promise.race([interrupted, exited]);
    watch = group.watch();
    const expired = sleep(drainMs, false, { ref: false });
    const complete = await Promise.race([interrupted, drained, expired]);
    // A failure stays a failure even if its log is cut short.
    if (!complete && code === 0) throw new ProcessError('incomplete_output');
    const result: RunResult = { stdout: stdout.bytes(), stderr: stderr.bytes(), code };
    if (stdout.truncated || !complete) result.truncated = true;
    return result;
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    signal?.removeEventListener('abort', abort);
    await group.end();
    child.stdin?.destroy();
    for (const stream of outputs) stream.destroy();
    child.unref();
  }
}
