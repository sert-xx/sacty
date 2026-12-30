import type { Check, Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { completeSelection, fail } from '@sacty/domain/job';
import { ProcessError, run, type RunResult } from '@sacty/system/process';
import { unchanged } from '@sacty/system/worktree';

import { CheckLog } from './checks/log.js';
import { measure } from './checks/measure.js';
import { reportedTests, retainDiagnostics } from './checks/suite.js';
import { baseEnv } from './invocation.js';

export { checkFormatter, formatChanges } from './checks/format.js';

/** How much of a log is searched for the tests it reports. */
const maxLog = 1024 * 1024;

/**
 * Runs the operator's commands in `dir`, which must hold exactly the files of
 * the request, with the empty directory `home`. The caller limits the time with
 * the signal. A problem means that the checks gave no usable answer. A check
 * that ran and failed is a regular outcome.
 *
 * `onProgress` receives the number of passed checks when only the last one is
 * left. That can start read-only work, but is never evidence of success.
 */
export async function verify(
  request: Request,
  dir: string,
  home: string,
  signal?: AbortSignal,
  onProgress?: (passed: number) => void,
): Promise<Result> {
  const { checks: commands = [], files, input } = request;
  if (input.mode === 'measure') return measure(request, dir, home, signal);
  if (!(await unchanged(dir, files))) return modified();

  const inspecting = input.mode === 'inspect';
  const checks: Check[] = [];
  let failed = false;
  for (const command of commands) {
    const [program = '', ...args] = command;
    const log = new CheckLog();
    const started = performance.now();
    let outcome: RunResult;
    try {
      outcome = await run(program, args, {
        cwd: dir,
        env: baseEnv(home, home),
        signal,
        combined: true,
        maxBytes: maxLog,
        overflow: 'truncate',
        onOutput: (chunk) => {
          log.write(chunk);
        },
      });
    } catch (error) {
      return unanswered(error);
    }
    const duration = Math.round(performance.now() - started);
    // Build output is fine, but a check of altered files proves nothing.
    if (!(await unchanged(dir, files))) return modified();

    const check: Check = {
      command,
      exit: outcome.code,
      output: '',
      truncated: false,
      duration_ms: duration,
    };
    checks.push(inspecting ? check : { ...check, ...recorded(outcome, log, files) });
    failed ||= outcome.code !== 0;
    if (failed && !inspecting && !request.collect_failures) break;
    if (request.progress && !failed && checks.length === commands.length - 1) onProgress?.(checks.length);
  }
  return { checks, usage: { input_tokens: 0, output_tokens: 0 } };
}

function recorded(
  { stdout, code, truncated = false }: RunResult,
  log: CheckLog,
  files: Files,
): Pick<Check, 'output' | 'truncated' | 'test_selection'> {
  const output = log.text();
  // The output of a failed command can also end early, within the window.
  const record = { output, truncated: truncated || log.truncated };
  if (code !== 0) return record;
  // The end of a larger log may still have the totals, but the names of the
  // files would be incomplete.
  const selection = truncated ? reportedTests(output) : reportedTests(stdout.toString(), files);
  if (selection === undefined) return record;
  const compact = log.truncated && selection.count > 0 && completeSelection(selection);
  return {
    ...record,
    ...(compact && { output: retainDiagnostics(stdout, output) }),
    test_selection: selection,
  };
}

function modified(): Result {
  return fail(
    'workspace_changed',
    '検証対象が変更されました。入力ファイルを上書きする検証コマンドや別プロセスを確認してください。',
  );
}

function unanswered(error: unknown): Result {
  if (!(error instanceof ProcessError)) throw error;
  switch (error.reason) {
    case 'timeout':
      return fail('timeout', '検証が制限時間を超えました。');
    case 'cancelled':
      return fail('process', '検証を中断しました。');
    case 'start':
      return fail('check_start', '検証を実行できません。コマンドと実行イメージを確認してください。');
    default:
      return fail(
        'check_io',
        '検証出力の回収が完了しませんでした。子プロセスを残さずに終了するコマンドを使用してください。',
      );
  }
}
