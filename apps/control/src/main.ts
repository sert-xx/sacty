import { resolve } from 'node:path';

import { describeFailure } from '@sacty/application/errors';
import { openService, resolvePaths } from '@sacty/bootstrap/start';
import { systemSecret } from '@sacty/config/secrets';

import { createHandler } from './http.js';
import { parseArguments, usage } from './startup/arguments.js';
import { isInterruption, runControl } from './startup/run.js';
import { stopOnSignals } from './startup/signals.js';

const { env } = process;
const signal = stopOnSignals(process, () => process.exit(1));

try {
  const { help, paths, ...access } = parseArguments(process.argv.slice(2), env);
  if (help) {
    console.log(usage);
  } else {
    // The build puts this program into bin, beside apps.
    const webRoot = resolve(env.SACTY_V2_WEB_ROOT || resolve(import.meta.dirname, '../apps/web/out'));
    await runControl({ ...access, paths: resolvePaths(paths, env), webRoot }, signal, {
      env,
      secret: systemSecret,
      openService,
      createHandler,
      info: (line) => console.log(line),
    });
  }
} catch (error) {
  if (!isInterruption(error, signal)) {
    const { message } = describeFailure(error);
    // Settings can contain characters that control a terminal.
    console.error('sacty-control:', message.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd'));
    process.exitCode = 1;
  }
}

// The journal is closed. Nothing that is still open may keep the process.
setTimeout(() => process.exit(), 2_000).unref();
