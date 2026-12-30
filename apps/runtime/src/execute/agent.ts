import { dirname } from 'node:path';

import type { Request, Result } from '@sacty/contracts/job';
import { maxResponse } from '@sacty/contracts/job';
import type { Delta, Files } from '@sacty/contracts/worktree';
import { fail, validateResult } from '@sacty/domain/job';
import { forbidsChange } from '@sacty/domain/job/prohibitions';
import { type OutputName, ProcessError, run, type RunResult } from '@sacty/system/process';
import { collect, limitMessage, materialize, unchanged } from '@sacty/system/worktree';

import { checkFormatter, formatChanges } from '../checks.js';
import { decodeAgent } from '../decode.js';
import { helperIndex } from '../helpers.js';
import { type Invocation, maxAgentOutput, prepare, ProhibitionError, SourceIndexError } from '../invocation.js';
import { guideFiles } from '../prompt.js';
import { type Area, remove } from './area.js';
import { containsCredential } from './credential.js';

/** Leaves room for the status that carries the result. */
const maxResult = maxResponse - 2048;

/**
 * Runs the CLI of one worker and accepts its answer only as a whole. `pack` has
 * already been compared with the request. Each attempt gets its own copy of it,
 * because the workers of one environment could change a shared one. `formatter`
 * replaces the one of the image.
 */
export async function runAgent(
  request: Request,
  area: Area,
  signal: AbortSignal,
  pack?: Files,
  formatter?: string,
): Promise<Result> {
  // Comes before prepare, which can write the login below this directory.
  const unusable = await checkFormatter(request, dirname(area.source), signal, formatter);
  if (unusable) return unusable;
  if (request.stage !== 'respond') {
    try {
      await materialize(area.guide, guideFiles(request, pack));
    } catch {
      return fail('context', '規約または差分を展開できません。');
    }
  }
  let invocation: Invocation;
  try {
    const helpers = pack && (await helperIndex(pack, area.home));
    // The promise about the changes is kept by withChanges.
    const support = { pack, helpers, checksChanges: true };
    invocation = await prepare(request, area.source, area.home, area.guide, support);
  } catch (error) {
    if (error instanceof ProhibitionError) return fail('context', error.message);
    if (error instanceof SourceIndexError) return fail('workspace', error.message);
    // The credential has already been checked, so this is about the environment.
    return fail('workspace', '担当の実行を準備できません。空き容量と実行環境を確認してください。');
  }
  const { out, problem } = await launch(invocation, area.source, signal);
  const answer = await decodeAgent(request, out, invocation.last, pack);
  const result = problem ?? (await accept(request, answer, area, signal, formatter));
  // A turn is paid for even if its answer is rejected.
  return { ...result, usage: answer.usage };
}

interface Outcome {
  out: RunResult;
  /** Set if the output does not belong to a completed run. */
  problem?: Result;
}

/** Keeps the output of an interrupted run, because it can already hold the usage. */
async function launch(invocation: Invocation, cwd: string, signal: AbortSignal): Promise<Outcome> {
  const { command, args, env, input } = invocation;
  const chunks: Buffer[] = [];
  let size = 0;
  const onOutput = (chunk: Buffer, name: OutputName): void => {
    if (name !== 'stdout' || size >= maxAgentOutput) return;
    size += chunk.length;
    chunks.push(chunk);
  };
  try {
    return { out: await run(command, args, { cwd, env, input, signal, maxBytes: maxAgentOutput, onOutput }) };
  } catch (error) {
    const out = { stdout: Buffer.concat(chunks), stderr: Buffer.alloc(0), code: 1 };
    return { out, problem: interruption(error) };
  }
}

function interruption(error: unknown): Result {
  switch (error instanceof ProcessError ? error.reason : undefined) {
    case 'timeout':
      return fail('timeout', 'AI の実行が制限時間を超えました。');
    case 'cancelled':
      return fail('process', '実行を中断しました。');
    case 'output_limit':
      return fail('output_limit', 'CLI の出力が上限を超えました。');
    case 'incomplete_output':
      return fail('process', 'CLI の終了後も子プロセスが残り、出力を回収できませんでした。');
    default:
      return fail('process', 'CLI の起動または実行に失敗しました。イメージ内の CLI を確認してください。');
  }
}

async function accept(
  request: Request,
  answer: Result,
  area: Area,
  signal: AbortSignal,
  formatter?: string,
): Promise<Result> {
  if (answer.problem) return answer;
  if (request.stage !== 'implement') return deliverable(request, answer);
  const collected = await withChanges(request, answer, area.source);
  if (collected.problem) return collected;
  const accepted = deliverable(request, collected);
  // Unfinished work is only kept for a person. A formatter that fails would
  // replace the report and lose the edits.
  if (accepted.problem || accepted.unmet) return accepted;
  // The formatter must not find the login. A read-only cache in the home would
  // stop formatChanges from removing it, and that reports a home that is left.
  await remove(area.home).catch(() => undefined);
  const formatted = await formatChanges(request, accepted, area.source, area.home, signal, formatter);
  return formatted.problem ? formatted : deliverable(request, formatted);
}

/** Every edit is either in the result or a reason to reject it. */
async function withChanges(request: Request, answer: Result, dir: string): Promise<Result> {
  let changes: Delta;
  try {
    changes = await collect(dir, request.files);
  } catch (error) {
    const limit = limitMessage(error);
    if (limit !== '') return fail('scope', limit);
    return fail(
      'workspace',
      '作業結果を読み取れません。リンクや保護対象のパス、ファイルの権限を確認してください。',
    );
  }
  // Collecting skips directories that are named like build output, even if the
  // project keeps files there.
  const unreported = Object.entries(request.files).filter(([name]) => !Object.hasOwn(changes, name));
  if (!(await unchanged(dir, Object.fromEntries(unreported)))) {
    return fail(
      'scope',
      '生成物として扱うフォルダー（target や coverage など）にある既存ファイルの変更は回収できません。変更の対象を確認してください。',
    );
  }
  if (Object.keys(changes).some((name) => forbidsChange(request, name))) {
    return fail('scope', '規約が変更を禁止しているファイルへの変更があるため、成果を採用できません。');
  }
  if (answer.question && Object.keys(changes).length > 0) {
    return fail('invalid_output', '依頼者に選択を求める場合はファイルを変更しないでください。');
  }
  return { ...answer, changes };
}

/** Rejects an outcome that must not, or could not, leave this environment. */
function deliverable(request: Request, result: Result): Result {
  if (containsCredential(result, request.credential)) {
    return fail('credential_output', '認証情報を含む可能性のある成果を破棄しました。');
  }
  try {
    // The report of unmet work is handed on together with whatever was done.
    validateResult(result, request.stage, { holdsUnmet: true });
  } catch {
    return fail('invalid_output', '成果が工程の形式に一致しません。この工程だけを再試行できます。');
  }
  if (Buffer.byteLength(JSON.stringify(result)) > maxResult) {
    return fail('output_limit', '成果が回収可能なサイズを超えました。');
  }
  return result;
}
