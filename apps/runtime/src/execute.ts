import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Request, Result } from '@sacty/contracts/job';
import { fail, validateRequest } from '@sacty/domain/job';

import { verify } from './checks.js';
import { runAgent } from './execute/agent.js';
import { type Area, createArea, remove } from './execute/area.js';

/**
 * Runs one stage in directories of its own and removes them afterwards. Always
 * resolves: whatever goes wrong is a problem in the result, never a success.
 *
 * Only for a disposable container. A process that moved to another session is
 * not found here, so the caller has to check for leftovers before it trusts the
 * result.
 */
export async function execute(
  request: Request,
  signal?: AbortSignal,
  onProgress?: (passed: number) => void,
): Promise<Result> {
  if (!executable(request)) return fail('invalid_request', 'ワーカーへの要求を検証できませんでした。');
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new DOMException('The stage took too long', 'TimeoutError'));
  }, request.timeout_seconds * 1000);
  const interrupted = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;

  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), 'sacty-'));
    return await runStage(request, root, interrupted, onProgress);
  } catch {
    // The error may quote paths or output.
    if (root === undefined) return fail('workspace', '作業領域を作れません。空き容量を確認してください。');
    return fail('process', '工程を最後まで実行できませんでした。実行環境を作り直してください。');
  } finally {
    clearTimeout(timer);
    // Only a leftover process can prevent this, and the caller looks for those.
    if (root !== undefined) await remove(root).catch(() => undefined);
  }
}

/** The files of a workspace have to be resolved before. */
function executable(request: Request): boolean {
  try {
    validateRequest(request);
  } catch {
    return false;
  }
  return request.workspace === undefined;
}

async function runStage(
  request: Request,
  root: string,
  signal: AbortSignal,
  onProgress?: (passed: number) => void,
): Promise<Result> {
  let area: Area;
  try {
    // A consultation reads its sources only through the lookup.
    area = await createArea(root, request.stage === 'respond' ? {} : request.files);
  } catch {
    return fail('workspace', 'ソースを展開できません。容量と対象パスを確認してください。');
  }
  if (request.stage === 'verify') return verify(request, area.source, area.home, signal, onProgress);
  return runAgent(request, area, signal);
}
