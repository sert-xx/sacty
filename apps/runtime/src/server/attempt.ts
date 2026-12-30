import { digest } from '@sacty/contracts/digest';
import { maxResponse } from '@sacty/contracts/job';
import type { Request, Result } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';
import type { Files } from '@sacty/contracts/worktree';
import { fail } from '@sacty/domain/job';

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
 * An ID stands for one execution of one request. Only the remaining time and the
 * value of the credential can change until the request is sent again.
 */
export function identify(request: Request): string {
  const { credential } = request;
  return digest({
    ...request,
    timeout_seconds: 0,
    credential: credential && { ...credential, value: '' },
  });
}

/** Without a result, the attempt would stay open and could never be repeated. */
export async function obtain(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch {
    // The error can quote a credential or the output of a command.
    return fail('process', '担当の実行が中断しました。実行環境を作り直してください。');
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
