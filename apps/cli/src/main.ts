import { isatty } from 'node:tty';

import { describeFailure } from '@sacty/application/errors';
import { openService } from '@sacty/bootstrap/start';

import { terminalText } from './extra/output.js';
import { readText } from './input.js';
import { continueAs } from './launch.js';
import { runProgram } from './program.js';

const stop = new AbortController();
// A second signal ends the process at once, as usual.
for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => stop.abort());
// The reader of a pipe can leave early, as head does.
process.stdout.on('error', () => process.exit(1));

try {
  await runProgram(process.argv.slice(2), {
    env: process.env,
    signal: stop.signal,
    write: (text) => {
      process.stdout.write(text);
    },
    // A log or another program that collects the errors is no person.
    remark: (text) => {
      if (isatty(2)) process.stderr.write(text);
    },
    read: (limit) => readText(process.stdin, stop.signal, limit),
    interactive: isatty(1),
    open: openService,
    // The build puts all programs into one directory. Behind a symbolic link
    // with another name, this is still the directory of the real file.
    launch: (program, args) => continueAs(import.meta.dirname, program, args, stop.signal),
  });
} catch (error) {
  const { kind, message } = describeFailure(error);
  if (stop.signal.aborted && kind === 'timeout') {
    // The person who stopped it needs no explanation, but a script has to notice.
    process.exitCode = 130;
  } else {
    process.stderr.write(`sacty-v2: ${terminalText(message)}\n`);
    process.exitCode = 1;
  }
}
