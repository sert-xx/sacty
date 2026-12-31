import type { Result } from '@sacty/contracts/job';
import { fail } from '@sacty/domain/job';
import type { RunResult } from '@sacty/system/process';

import { isRecord } from '../sources/query.js';
import { parseObject } from './turn.js';

const authentication = [
  'failed to authenticate',
  'not logged in',
  'unauthorized',
  'authentication_error',
  'invalid_api_key',
  'invalid api key',
  'login reached',
  'token has expired',
];
const turnLimit = ['error_max_turns', 'reached max turns', 'maximum number of turns'];
const usageLimit = [
  'rate_limit',
  'rate limit',
  'too many requests',
  'usage limit',
  'spend cap',
  'quota exceeded',
  'credit balance',
  '429 too',
];
/** A kind that Claude Code reports, and a sentence of Codex. */
const congestion = ['overloaded_error', 'model is at capacity'];

/**
 * Explains why a CLI failed. Never returns any of its text, which can contain
 * a credential, a part of the prompt or the work of the model.
 */
export function classify(out: RunResult): Result {
  const text = diagnostics(out).toLowerCase();
  const has = (keys: readonly string[]): boolean => keys.some((key) => text.includes(key));
  if (has(authentication)) {
    return fail('auth', '認証できませんでした。ログインと認証方式を確認してください。');
  }
  if (has(turnLimit)) {
    return fail(
      'turn_limit',
      'Claude Code が工程内のターン上限に達しました。途中の成果は採用していません。依頼を絞って再開してください。',
    );
  }
  if (has(usageLimit)) {
    return fail(
      'limit',
      '利用上限またはレート制限に達しました。時間を置いて再開し、続く場合は契約か組織の上限を確認してください。',
    );
  }
  if (out.truncated === true) return fail('output_limit', 'CLI の出力が上限を超えました。');
  if (endedBySignal(out.code)) {
    return fail('process', 'CLI の起動または実行に失敗しました。イメージ内の CLI を確認してください。');
  }
  if (has(congestion)) {
    return fail('cli', 'AI の提供元が混雑しています。時間を置いて再開してください。');
  }
  return fail(
    'cli',
    `CLI が正常に終了しませんでした（終了コード ${out.code}）。指定のモデルを今の契約で使えるかと、接続先を確認してください。`,
  );
}

/** Linux has 64 signals. A higher code, such as 255, comes from the command itself. */
function endedBySignal(code: number): boolean {
  return code > 128 && code <= 128 + 64;
}

/**
 * Selects what the CLI says about itself. Its events also repeat source code
 * and answers, and a project about logins must not look like a failed login.
 */
function diagnostics({ stderr, stdout }: RunResult): string {
  const messages: unknown[] = [stderr.toString()];
  for (const line of stdout.toString().split('\n')) {
    const event = parseObject(line);
    if (event !== undefined) messages.push(...eventMessages(event));
    // An event that was cut off can hold anything.
    else if (!line.trimStart().startsWith('{')) messages.push(line);
  }
  return messages.filter((message) => typeof message === 'string').join('\n');
}

function eventMessages(event: Record<string, unknown>): unknown[] {
  const { api_error_type: kind, error, errors, result, subtype } = event;
  switch (event.type) {
    case 'result': {
      // The text of a successful turn is the answer of the model.
      const failed = event.is_error === true || subtype !== 'success';
      // The text does not always name the kind, such as "You've hit your weekly limit".
      return [subtype, ...(Array.isArray(errors) ? errors : []), ...(failed ? [kind, result] : [])];
    }
    case 'error':
      return [event.message];
    case 'turn.failed':
      return isRecord(error) ? [error.message] : [];
    default:
      return [];
  }
}
