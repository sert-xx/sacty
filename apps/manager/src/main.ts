import { loadConfig } from '@sacty/config/load';

import { parseArguments, usage } from './arguments.js';
import { isBridge } from './bridge/arguments.js';
import { startBridge } from './bridge.js';
import { runManager } from './run.js';

const stop = new AbortController();
// A second signal ends the process at once, as usual.
for (const name of ['SIGINT', 'SIGTERM'] as const) process.once(name, () => stop.abort());

try {
  const args = process.argv.slice(2);
  if (isBridge(args)) {
    await startBridge(args, stop.signal, (line) => console.log(line));
  } else {
    const options = parseArguments(args);
    if (options.help) {
      console.log(usage);
    } else {
      await runManager(await loadConfig(options.config), options, stop.signal, {
        info: (line) => console.log(line),
        warn: (line) => console.error(line),
      });
    }
  }
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  // Settings can contain characters that control a terminal.
  console.error('sacty-manager:', message.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd'));
  process.exitCode = 1;
}
