import type { ManagerErrorCode } from '@sacty/contracts/backend';

const messages: Record<ManagerErrorCode, string> = {
  invalid: '実行先の応答が契約に一致しません',
  access:
    '実行先にアクセスできません。接続用の認証、実行ユーザーの権限、実行先で許可しているイメージと取得元を確認してください',
  missing: '試行の実行環境が見つかりません',
  conflict: '同名の別リソースがあります。変更せず停止しました',
  configuration:
    '実行先の設定を確認してください。必要なCLI、コンテキスト、名前空間、起動設定を見直してください',
  image: '実行イメージが見つからないか取得できません。名前、ビルド、レジストリの読み取り権限を確認してください',
  source: '実行環境が指定コミットを取得できません。GitHub の認証、対象パスと取得権限を確認してください',
  unavailable: '実行先と通信できません。接続設定と稼働状況を確認してください',
};

/** Shown to people. It never quotes a CLI, whose output can expose credentials. */
export class ExecutionError extends Error {
  readonly code: ManagerErrorCode;

  constructor(code: ManagerErrorCode, message: string = messages[code]) {
    super(message);
    this.name = 'ExecutionError';
    this.code = code;
  }
}

/**
 * The data is larger than one transfer can be, so this side has not sent it. Its
 * code is also used for replies. Only `oversized` tells the two apart.
 */
export class TransferLimitError extends ExecutionError {
  readonly oversized = true;

  constructor() {
    super('invalid', '依頼データが転送上限を超えています');
  }
}

export function hasCode(error: unknown, code: ManagerErrorCode): error is ExecutionError {
  return error instanceof ExecutionError && error.code === code;
}

/** Reduces the diagnostics of a CLI to a known cause that a person can act on. */
export function commandError(stderr: string): ExecutionError {
  const text = stderr.toLowerCase();
  const has = (...parts: string[]): boolean => parts.every((part) => text.includes(part));
  if (has('context', 'does not exist') || has('namespaces', 'not found') || has('no such network')) {
    return new ExecutionError('configuration');
  }
  if (has('permission denied') || has('forbidden') || has('unauthorized') || has('must be logged in')) {
    return new ExecutionError('access');
  }
  if (has('no such image') || has('unable to find image')) return new ExecutionError('image');
  return new ExecutionError('unavailable');
}
