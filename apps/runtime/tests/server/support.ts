import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Request, Result } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Files } from '@sacty/contracts/worktree';
import { fail } from '@sacty/domain/job';

import type { Run } from '../../src/server/attempt.js';

export const success: Result = {
  summary: '登録の順序を直した',
  usage: { input_tokens: 8, output_tokens: 3 },
};

interface Call {
  request: Request;
  signal: AbortSignal | undefined;
  onProgress: ((passed: number) => void) | undefined;
  pack: Files | undefined;
  finish: (result: Result) => void;
}

/** Stands in for the execution. Each run ends when the test or the signal says so. */
export class ControlledRuns {
  readonly calls: Call[] = [];

  readonly run: Run = (request, signal, onProgress, pack) => {
    const { promise, resolve } = Promise.withResolvers<Result>();
    signal?.addEventListener('abort', () => resolve(fail('timeout', '中断しました')), { once: true });
    this.calls.push({ request, signal, onProgress, pack, finish: resolve });
    return promise;
  };
}

export async function directory(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'sacty-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export async function listening(path: string): Promise<void> {
  const limit = performance.now() + 5_000;
  while (!existsSync(path)) {
    assert.ok(performance.now() < limit, 'the server did not start');
    await sleep(5);
  }
}

/** A new copy each time, because the receiver erases what it reads. */
export function encoded(value: unknown): Readable {
  return Readable.from([Buffer.from(canonicalJson(value))]);
}
