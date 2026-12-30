import { readFile } from 'node:fs/promises';

import { runCommand } from './command.js';
import { execute } from './execute.js';
import { githubSnapshot, publishFromStdin } from './github.js';

function stopSignal(): AbortSignal {
  const stop = new AbortController();
  for (const name of ['SIGTERM', 'SIGINT'] as const) {
    process.on(name, () => {
      stop.abort();
    });
  }
  return stop.signal;
}

process.exitCode = await runCommand(process.argv.slice(2), {
  path: '/tmp/sacty-runtime.sock',
  run: execute,
  fetchSnapshot: githubSnapshot,
  publish: () => publishFromStdin(),
  readMounts: () => readFile('/proc/self/mountinfo', 'utf8'),
  stopSignal,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
});

// An attempt that ignores its interruption must not outlive the server. Leaving
// this way also stops the commands that are still running.
setTimeout(() => process.exit(), 1_000).unref();
