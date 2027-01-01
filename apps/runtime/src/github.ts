import { readFile } from 'node:fs/promises';

import { maxRequest } from '@sacty/contracts/job';
import type { Snapshot } from '@sacty/contracts/worktree';
import { validateSource } from '@sacty/domain/job';
import { capture } from '@sacty/system/worktree';

import { checkLogin, parseInput } from './github/input.js';
import { publish } from './github/publish.js';
import { fetchArgs, withRepository } from './github/repository.js';

/** Ends the commands before the caller's limit of 120 seconds, which only ends this process. */
const publishMs = 110_000;

/**
 * Reads the selected files of exactly one commit. Their names are checked first,
 * so the content of a protected or unselected file is never requested. Without
 * paths it selects the whole tree. An empty token stands for the prepared login.
 */
export async function githubSnapshot(
  repo: string,
  commit: string,
  paths: readonly string[],
  token: string,
  signal?: AbortSignal,
): Promise<Snapshot> {
  const sources = paths.length > 0 ? paths : undefined;
  validateSource({ github: repo, commit, paths: sources, files: null }, true);
  return withRepository({ github: repo, token, signal }, async ({ dir, git, fetchCommit }) => {
    await fetchCommit(commit);
    const prefetch = async (ids: string): Promise<void> => {
      await git([...fetchArgs, '--no-write-fetch-head', '--stdin', 'origin'], ids);
    };
    return capture(dir, commit, { sources, signal, prefetch });
  });
}

/**
 * Publishes the approved change from the standard input and prints its commit.
 * Only for a new container that has neither a checkout nor an agent. The input
 * carries the login, or a read-only mount does. Errors are safe to print. See
 * `publish` for what they prove.
 */
export async function publishFromStdin(signal?: AbortSignal): Promise<void> {
  const limit = AbortSignal.timeout(publishMs);
  const { publication, token } = parseInput(await readInput());
  checkLogin(await readFile('/proc/self/mountinfo', 'utf8'), token);
  const head = await publish(publication, token, signal ? AbortSignal.any([signal, limit]) : limit);
  process.stdout.write(`${head}\n`);
}

async function readInput(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxRequest) throw new Error('公開の依頼が上限を超えています');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
