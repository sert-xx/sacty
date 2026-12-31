import { digest } from '@sacty/contracts/digest';
import { maxResponse } from '@sacty/contracts/job';
import type { Request, Result } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Files } from '@sacty/contracts/worktree';
import { fail } from '@sacty/domain/job';

import { withStatus } from '../usage.js';

/**
 * Runs one stage. Everything that goes wrong is a problem in the result.
 *
 * `pack` holds the files of the packed skills by their path in the guide
 * directory. It is present if and only if the material of the request names it.
 * Every attempt of the environment shares these files, so never change them.
 */
export type Run = (
  request: Request,
  signal?: AbortSignal,
  onProgress?: (passed: number) => void,
  pack?: Files,
) => Promise<Result>;

/** Room for the rest of the reply that carries a result. */
const envelopeBytes = 2048;

/**
 * An ID stands for one execution of one request. Until the request is sent again,
 * only the remaining time and the value of the credential can change, and the
 * wish for the details of the usage. A sender takes that back if somebody on the
 * way seems to refuse it, and the first request may still have arrived. What the
 * attempt returns was decided by the request that started it.
 */
export function identify(request: Request): string {
  const { credential } = request;
  return digest({
    ...request,
    timeout_seconds: 0,
    credential: credential && { ...credential, value: '' },
    usage_details: undefined,
  });
}

/** Without a result, the attempt would stay open and could never be repeated. */
export async function obtain(request: Request, work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch {
    // The error can quote a credential or the output of a command.
    const problem = fail('process', '担当の実行が中断しました。実行環境を作り直してください。');
    return withStatus(request, problem, 'unreported');
  }
}

/** Replaces a result that no client could read. What was used still counts. */
export function deliverable(result: Result): Result {
  if (encodedSize(result) <= maxResponse - envelopeBytes) return result;
  const message = '成果と変更前の内容を、回収できる形式と大きさに収められませんでした。';
  return { ...fail('output_limit', message), usage: result.usage };
}

function encodedSize(result: Result): number {
  try {
    return Buffer.byteLength(canonicalJson(result));
  } catch {
    return Infinity;
  }
}
