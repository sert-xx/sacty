import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

import type { Credential, Request, Result, Usage } from '@sacty/contracts/job';
import { maxResponse, Outage } from '@sacty/contracts/job';
import type { Delta, Files } from '@sacty/contracts/worktree';
import { fail, validateResult } from '@sacty/domain/job';
import { forbidsChange } from '@sacty/domain/job/prohibitions';
import { type OutputName, ProcessError, run, type RunResult } from '@sacty/system/process';
import { Capture } from '@sacty/system/process/capture';
import { collect, limitMessage, materialize, unchanged } from '@sacty/system/worktree';

import { checkFormatter, formatChanges } from '../checks.js';
import { decodeAgent } from '../decode.js';
import { RunReader } from '../decode/stream.js';
import { helperIndex } from '../helpers.js';
import { type Invocation, maxAgentOutput, prepare, ProhibitionError, SourceIndexError } from '../invocation.js';
import { MissingConnection, runtimeLogin } from '../invocation/runtime-connection.js';
import { guideFiles } from '../prompt.js';
import { withoutModels } from '../usage.js';
import { type Area, remove } from './area.js';
import { containsCredential } from './credential.js';

/** Leaves room for the status that carries the result. */
const maxResult = maxResponse - 2048;

/**
 * Runs the CLI of one worker and accepts its answer only as a whole. `pack` has
 * already been compared with the request. Each attempt gets its own copy of it,
 * because the workers of one environment could change a shared one. `formatter`
 * replaces the one of the image.
 *
 * Once the CLI runs, the usage has the details that the request asks for. So a
 * result without them tells that it was never started.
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
  let original: Credential | undefined;
  const runtime = request.credential?.mode === 'runtime';
  try {
    const helpers = pack && (await helperIndex(pack, area.home));
    // The promise about the changes is kept by withChanges.
    const support = { pack, helpers, checksChanges: true };
    invocation = await prepare(request, area.source, area.home, area.guide, support);
    if (runtime) original = await runtimeLogin(invocation.env);
  } catch (error) {
    if (error instanceof MissingConnection) return fail(Outage.auth, error.message);
    if (error instanceof ProhibitionError) return fail('context', error.message);
    if (error instanceof SourceIndexError) return fail('workspace', error.message);
    // The credential has already been checked, so this is about the environment.
    return fail('workspace', '担当の実行を準備できません。空き容量と実行環境を確認してください。');
  }
  const outcome = await launch(invocation, area.source, signal);
  if (outcome.out === undefined) return outcome.problem;
  const decoded = await decodeAgent(request, outcome.out, invocation.last, pack);
  // Comes first, because a defect of the usage must not cost the work.
  // A key supplied by the worker must not be copied into the request or sent back to the controller.
  const value = invocation.runtimeKey && invocation.env[invocation.runtimeKey];
  const guard: (Credential | undefined)[] = [request.credential, original];
  if (value) guard.push({ mode: 'api-key', value });
  if (runtime) {
    try {
      const refreshed = await runtimeLogin(invocation.env);
      if (refreshed?.value !== original?.value) guard.push(refreshed);
    } catch {
      return {
        ...fail('credential_output', '更新後の認証を確認できないため、成果を破棄しました。'),
        usage: withoutRuntimeNames(decoded.usage),
      };
    }
  }
  const answer = { ...decoded, usage: disclosed(decoded.usage, guard) };
  const result = outcome.problem ?? (await accept(request, answer, area, signal, guard, formatter));
  // A turn is paid for even if its answer is rejected.
  return { ...result, usage: answer.usage };
}

/** The details hold names that the CLI wrote, and nobody knows what is in them. */
type Guard = readonly (Credential | undefined)[];
function disclosed(usage: Usage, guard: Guard): Usage {
  return usage.details && guard.some((c) => containsCredential({ usage }, c))
    ? withoutRuntimeNames(usage)
    : usage;
}

function withoutRuntimeNames(usage: Usage): Usage {
  return usage.details === undefined ? usage : { ...usage, details: withoutModels(usage.details) };
}

type Outcome =
  /** The CLI never ran. */
  | { out?: undefined; problem: Result }
  /** The problem is set if the output does not belong to a completed run. */
  | { out: RunResult; problem?: Result };

/** Keeps the output of an interrupted run, because it can already hold the usage. */
async function launch(invocation: Invocation, cwd: string, signal: AbortSignal): Promise<Outcome> {
  const { command, args, env, input, streamed } = invocation;
  const kept = streamed ? new RunReader(maxAgentOutput) : new Capture(maxAgentOutput);
  const onOutput = (chunk: Buffer, name: OutputName): void => {
    if (name === 'stdout') kept.add(chunk);
  };
  const options = { cwd, env, input, signal, onOutput, maxBytes: maxAgentOutput, discard: streamed };
  // Then the interruption below comes from the time before the start.
  const late = signal.aborted;
  try {
    const out = await run(command, args, options);
    if (!streamed) return { out };
    return { out: { ...out, stdout: kept.bytes(), truncated: out.truncated === true || kept.truncated } };
  } catch (error) {
    if (late || (error instanceof ProcessError && error.reason === 'start')) {
      return { problem: interruption(error, cwd) };
    }
    const out = { stdout: kept.bytes(), stderr: Buffer.alloc(0), code: 1 };
    return { out, problem: interruption(error, cwd) };
  }
}

function interruption(error: unknown, cwd: string): Result {
  // A workspace that is gone has the same code, but says nothing about the CLI.
  if (error instanceof ProcessError && error.code === 'ENOENT' && existsSync(cwd)) {
    return fail(
      Outage.missing,
      '実行イメージに担当の CLI がないため、AI を起動していません。イメージを確認してください。',
    );
  }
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
  guard: Guard,
  formatter?: string,
): Promise<Result> {
  if (answer.problem) return answer;
  if (request.stage !== 'implement') return deliverable(request, guard, answer);
  const collected = await withChanges(request, answer, area.source);
  if (collected.problem) return collected;
  const accepted = deliverable(request, guard, collected);
  // Unfinished work is only kept for a person. A formatter that fails would
  // replace the report and lose the edits.
  if (accepted.problem || accepted.unmet) return accepted;
  // The formatter must not find the login. A read-only cache in the home would
  // stop formatChanges from removing it, and that reports a home that is left.
  await remove(area.home).catch(() => undefined);
  const formatted = await formatChanges(request, accepted, area.source, area.home, signal, formatter);
  return formatted.problem ? formatted : deliverable(request, guard, formatted);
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
function deliverable(request: Request, guard: Guard, result: Result): Result {
  if (guard.some((c) => containsCredential(result, c))) {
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
