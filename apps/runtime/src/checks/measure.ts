import { isUtf8 } from 'node:buffer';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { Request, Result, SampleStatus } from '@sacty/contracts/job';
import { maxOperation } from '@sacty/contracts/policy';
import { fail, sampleKey } from '@sacty/domain/job';
import { canonicalObject } from '@sacty/domain/policy';
import { ProcessError, run, type RunResult } from '@sacty/system/process';
import { materialize, unchanged } from '@sacty/system/worktree';

import { baseEnv } from '../invocation.js';

const maxReplayMs = 30_000;

/**
 * Runs the operator's command twice on the same input and compares the answers.
 * The proposed operation reaches the command only as a JSON document on stdin.
 * The second run gets a fresh checkout and an empty home.
 *
 * Anything that prevents a reliable answer is a status of the sample. It says
 * nothing about the measured code.
 */
export async function measure(
  request: Request,
  dir: string,
  home: string,
  signal?: AbortSignal,
): Promise<Result> {
  const first = await replay(request, dir, home, signal);
  if (first.sample?.status !== 'ok') return first;

  let area: string;
  try {
    area = await mkdtemp(join(dirname(dir), 'measure-'));
  } catch {
    return fail('workspace', '実測用の領域を準備できません。');
  }
  try {
    const copy = join(area, 'source');
    const emptyHome = join(area, 'home');
    try {
      await materialize(copy, request.files);
      await mkdir(emptyHome, { mode: 0o700 });
    } catch {
      return fail('workspace', '実測用の原本を展開できません。');
    }
    const second = await replay(request, copy, emptyHome, signal);
    if (second.sample?.status !== 'ok' || second.sample.value === first.sample.value) return second;
    return sampled(request, 'unstable');
  } finally {
    // The command may leave something that cannot be removed. The answer stands.
    await rm(area, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function replay(request: Request, dir: string, home: string, signal?: AbortSignal): Promise<Result> {
  if (!(await unchanged(dir, request.files))) {
    return fail('workspace_changed', '比較対象が実測前に変更されています。');
  }
  const outcome = await answer(request, dir, home, signal);
  if (!(await unchanged(dir, request.files))) {
    return fail('workspace_changed', '実測で比較対象が書き換えられました。検証コマンドを確認してください。');
  }
  if (typeof outcome === 'string') return sampled(request, outcome);
  if (outcome.code !== 0) return sampled(request, 'unavailable');
  // Replacing invalid bytes could make two different answers equal.
  if (outcome.truncated || !isUtf8(outcome.stdout)) return sampled(request, 'invalid');
  const value = canonicalObject(outcome.stdout.toString());
  return value === undefined ? sampled(request, 'invalid') : sampled(request, 'ok', value);
}

async function answer(
  request: Request,
  dir: string,
  home: string,
  signal?: AbortSignal,
): Promise<RunResult | 'timeout' | 'unavailable'> {
  const [program = '', ...args] = measuredCommand(request);
  try {
    return await run(program, args, {
      cwd: dir,
      env: baseEnv(home, home),
      input: `${request.probe_input ?? ''}\n`,
      signal,
      // Both runs together stay within the time of the request.
      timeoutMs: Math.min(maxReplayMs, request.timeout_seconds * 500),
      maxBytes: maxOperation + 1,
      overflow: 'truncate',
    });
  } catch (error) {
    if (!(error instanceof ProcessError)) throw error;
    return error.reason === 'timeout' ? 'timeout' : 'unavailable';
  }
}

function measuredCommand({ checks = [] }: Request): readonly string[] {
  const [command = []] = checks;
  return command;
}

function sampled(request: Request, status: SampleStatus, value?: string): Result {
  const key = sampleKey(request.id, measuredCommand(request), request.probe_input ?? '');
  return {
    sample: { key, status, ...(value !== undefined && { value }) },
    usage: { input_tokens: 0, output_tokens: 0 },
  };
}
