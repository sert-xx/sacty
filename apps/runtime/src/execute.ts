import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles, fail, packDigest, validateRequest } from '@sacty/domain/job';

import { loadSession, receipts, clearSession } from './api/session.js';
import { verify } from './checks.js';
import { runAgent } from './execute/agent.js';
import { type Area, createArea, remove } from './execute/area.js';
import { withPermittedFiles } from './invocation.js';
import { withStatus } from './usage.js';

/**
 * Runs one stage in directories of its own and removes them afterwards. Always
 * resolves: whatever goes wrong is a problem in the result, never a success.
 * `pack` holds the files of the packed skills if and only if the material of the
 * request names them.
 *
 * Only for a disposable container. A process that moved to another session is
 * not found here, so the caller has to check for leftovers before it trusts the
 * result.
 */
export async function execute(
  request: Request,
  signal?: AbortSignal,
  onProgress?: (passed: number) => void,
  pack?: Files,
): Promise<Result> {
  if (!executable(request)) return fail('invalid_request', 'ワーカーへの要求を検証できませんでした。');
  // Neither the skills of another version nor missing ones may go unnoticed.
  if (request.context.pack !== packDigest(pack && describeFiles(pack))) {
    const problem = fail(
      'context',
      'スキルのファイル一式が届いていないか、固定した内容と一致しません。実行環境を作り直してください。続く場合は、制御側と実行イメージの版をそろえてください。',
    );
    return withStatus(request, beforeAgent(request, problem), 'unstarted');
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new DOMException('The stage took too long', 'TimeoutError'));
  }, request.timeout_seconds * 1000);
  const interrupted = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;

  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), 'sacty-'));
    // Used for everything that follows. A file that is only left out in some
    // places would look as if the worker had deleted it.
    const result = await runStage(withPermittedFiles(request), root, interrupted, onProgress, pack);
    // A CLI that ran has left its own details.
    return withStatus(request, result, 'unstarted');
  } catch {
    // The error may quote paths or output.
    if (root === undefined) {
      const problem = fail('workspace', '作業領域を作れません。空き容量を確認してください。');
      return withStatus(request, beforeAgent(request, problem), 'unstarted');
    }
    const problem = fail('process', '工程を最後まで実行できませんでした。実行環境を作り直してください。');
    // The CLI may have run, and unknown is not free.
    return withStatus(request, problem, 'unreported');
  } finally {
    clearTimeout(timer);
    // Only a leftover process can prevent this, and the caller looks for those.
    if (root !== undefined) await remove(root).catch(() => undefined);
  }
}

/** Only use before the agent can run. Missing receipts after launch must remain an unknown outcome. */
function beforeAgent(request: Request, result: Result): Result {
  return request.input.services ? { ...result, service_calls: [] } : result;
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
  pack?: Files,
): Promise<Result> {
  let area: Area;
  try {
    // A consultation reads its sources only through the lookup.
    area = await createArea(root, request.stage === 'respond' ? {} : request.files);
  } catch {
    return beforeAgent(
      request,
      fail('workspace', 'ソースを展開できません。容量と対象パスを確認してください。'),
    );
  }
  if (request.stage === 'verify') return verify(request, area.source, area.home, signal, onProgress);
  if (!request.input.services) return runAgent(request, area, signal, pack);
  try {
    await loadSession(request.id, request.input.services);
    const result = await runAgent(request, area, signal, pack);
    return { ...result, service_calls: await receipts(request.id) };
  } finally {
    await clearSession(request.id);
  }
}
