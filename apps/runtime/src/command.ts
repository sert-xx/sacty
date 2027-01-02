import type { Readable, Writable } from 'node:stream';

import { PublicationError } from '@sacty/contracts/backend';
import { canonicalJson } from '@sacty/contracts/json';

import { apiCommand } from './api/cli.js';
import { serveProxy } from './api/proxy.js';
import { install } from './api/session.js';
import { externalCommand } from './operation.js';
import { checkLogin } from './github/input.js';
import { serveHelpers } from './helpers.js';
import { helperCommand } from './invocation/provider.js';
import { type FetchSnapshot, isOrigin, serveRuntime } from './runtime.js';
import { serveAttempt } from './server.js';
import type { Run } from './server/attempt.js';
import { exchange } from './server/client.js';
import { isOperation } from './server/message.js';
import { isLookup, serveSources } from './sources.js';

export interface CommandContext {
  /** The socket on which a server and its clients meet. */
  path: string;
  run: Run;
  fetchSnapshot: FetchSnapshot;
  /** Reads the approved change from the standard input and prints its commit. */
  publish: () => Promise<void>;
  /** The mount table of this process, as Linux describes it. */
  readMounts: () => Promise<string>;
  /** Only asked for by a server. Every other command ends at once on a signal. */
  stopSignal: () => AbortSignal;
  /** Lets a signal also stop what this process has started. Without it, a helper would go on alone. */
  exitOnSignal: () => void;
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
}

interface Task {
  /** Shown instead of the reason, which could quote a request. */
  failure: string;
  work: () => Promise<void>;
}

const usage =
  'usage: sacty-runtime serve ID STAGE SECONDS | runtime ID local|github|github-stdin SECONDS' +
  ' | start | status | runtime-exchange | sources|discovery|candidates|helpers INDEX' +
  ' | api --list | api CONNECTION METHOD /path | github [--github-stdin]';

function parseSeconds(text: string): number {
  return /^[0-9]{1,5}$/.test(text) ? Number(text) : 0;
}

function write(stream: Writable, data: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.write(data, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/**
 * Refuses a container that does not fit the announced way to receive the login.
 * The publication itself then only accepts an input that fits the container, so
 * neither way can replace the other.
 */
async function publishWith(fromInput: boolean, context: CommandContext): Promise<void> {
  const { publish, readMounts, stdout } = context;
  // The input is not read yet. Any text stands for the login that it must carry.
  checkLogin(await readMounts(), fromInput ? 'announced' : '');
  try {
    await publish();
  } catch (error) {
    // Of all reasons, only a proven one is told, and only as its code.
    if (error instanceof PublicationError) {
      await write(stdout, Buffer.from(`${canonicalJson({ error: error.code })}\n`));
    }
    throw error;
  }
}

function select(args: readonly string[], context: CommandContext): Task | undefined {
  const { path, run, fetchSnapshot, stopSignal, exitOnSignal, stdin, stdout } = context;
  const [command = '', first = '', second = '', third = ''] = args;
  if (command === 'api')
    return { failure: 'runtime API call unavailable', work: () => apiCommand(args.slice(1), stdin, stdout) };
  if (command === 'api-setup' && args.length === 1)
    return { failure: 'runtime API configuration unavailable', work: () => install(stdin) };
  if (command === 'api-proxy' && args.length === 2)
    return {
      failure: 'runtime API proxy unavailable',
      work: () => serveProxy(parseSeconds(first), stopSignal()),
    };
  if (args.length === 1 && (command === 'operation-proxy' || command === 'operate')) {
    return {
      failure: 'external operation unavailable',
      work: () => externalCommand(command, stdin, stdout, stopSignal()),
    };
  }
  if (args.length === 2 && isLookup(command)) {
    return { failure: 'worker lookup unavailable', work: () => serveSources(command, first) };
  }
  if (args.length === 2 && command === helperCommand) {
    const work = (): Promise<void> => {
      exitOnSignal();
      return serveHelpers(first);
    };
    return { failure: 'worker helpers unavailable', work };
  }
  if (args.length === 4 && command === 'serve') {
    const spec = { id: first, stage: second, ttl_seconds: parseSeconds(third), image: 'worker' };
    const work = (): Promise<void> => serveAttempt(spec, run, { path, signal: stopSignal() });
    return { failure: 'worker server unavailable', work };
  }
  if (args.length === 4 && command === 'runtime' && isOrigin(second)) {
    const options = { id: first, origin: second, run, fetchSnapshot };
    const seconds = parseSeconds(third);
    const work = (): Promise<void> => serveRuntime(options, { path, seconds, signal: stopSignal() });
    return { failure: 'worker server unavailable', work };
  }
  const fromInput = args.length === 2 && first === '--github-stdin';
  if (command === 'github' && (args.length === 1 || fromInput)) {
    return { failure: 'worker publication unavailable', work: () => publishWith(fromInput, context) };
  }
  if (args.length === 1 && isOperation(command)) {
    // The controller recognizes this text while the server is still starting.
    const failure = 'worker exchange unavailable';
    return { failure, work: async () => write(stdout, await exchange(path, command, stdin)) };
  }
  return undefined;
}

/** Runs one command of the container and returns its exit code. */
export async function runCommand(args: readonly string[], context: CommandContext): Promise<number> {
  const task = select(args, context);
  if (task === undefined) {
    context.stderr.write(`${usage}\n`);
    return 2;
  }
  try {
    await task.work();
    return 0;
  } catch {
    context.stderr.write(`${task.failure}\n`);
    return 1;
  }
}
