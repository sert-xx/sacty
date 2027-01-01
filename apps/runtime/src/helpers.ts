import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { digest } from '@sacty/contracts/digest';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles } from '@sacty/domain/job';

import { programs } from './helpers/run.js';
import { createHelperTool } from './helpers/tool.js';
import { minFree, writeFrozen } from './sources/frozen.js';
import { frames, respond, send } from './sources/protocol.js';

export { helperRuns } from './helpers/record.js';
export type { HelperRun } from './helpers/run.js';

/**
 * Freezes the packed skills for the helper tool and returns the path of the
 * copy, or undefined if none of their files can be run. No server is needed then.
 */
export async function helperIndex(pack: Files, home: string): Promise<string | undefined> {
  if (programs(pack).length === 0) return undefined;
  const path = join(home, indexName(pack));
  await writeFrozen(path, pack, minFree);
  return path;
}

/**
 * Offers the helpers on the standard streams until the input ends. The files are
 * read once and then only kept in memory.
 */
export async function serveHelpers(index: string): Promise<void> {
  const pack: Files = JSON.parse(await readFile(index, 'utf8'));
  // Nothing but the exact files leads to this name, so it also proves their form.
  if (indexName(pack) !== basename(index)) throw new Error('補助のファイルが固定した内容と一致しません');
  const left = new AbortController();
  const tool = createHelperTool(pack, dirname(index), left.signal);
  // One helper runs at a time. The input is still read in the meantime, because
  // its end is the only sign that the client has left.
  let answered = Promise.resolve();
  for await (const frame of frames(process.stdin)) {
    answered = answered.then(async () => {
      if (left.signal.aborted) return;
      const reply = await respond(frame, tool);
      if (reply !== undefined && !left.signal.aborted) await send(process.stdout, reply);
    });
  }
  left.abort();
  await answered;
}

/** The name is an argument of the server, where the agent cannot replace it. */
function indexName(pack: Files): string {
  return `helpers-${digest(describeFiles(pack))}.json`;
}
