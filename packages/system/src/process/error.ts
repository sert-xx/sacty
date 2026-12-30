export type ProcessFailure =
  /** The command never ran. `code` tells a missing command from a denied one. */
  | 'start'
  | 'timeout'
  | 'cancelled'
  | 'output_limit'
  /** The command ended well, but something it left behind held its output open. */
  | 'incomplete_output';

const messages: Readonly<Record<ProcessFailure, string>> = {
  start: 'コマンドを起動できません',
  timeout: 'コマンドが制限時間を超えました',
  cancelled: 'コマンドの実行を取り消しました',
  output_limit: 'コマンドの出力が上限を超えました',
  incomplete_output: 'コマンドの出力を最後まで回収できませんでした',
};

/** Never carries arguments, output or a cause, since each may hold a secret. */
export class ProcessError extends Error {
  readonly reason: ProcessFailure;
  /** The system error code, such as ENOENT. Only a failed start may have one. */
  readonly code: string | undefined;

  constructor(reason: ProcessFailure, code?: string) {
    super(messages[reason]);
    this.name = 'ProcessError';
    this.reason = reason;
    this.code = code;
  }
}

export function startError(error: unknown): ProcessError {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return new ProcessError('start', error.code);
  }
  return new ProcessError('start');
}

/** A signal made by AbortSignal.timeout() is a time limit, not a cancellation. */
export function interruption(signal: AbortSignal): ProcessError {
  const reason: unknown = signal.reason;
  const expired = reason instanceof Error && reason.name === 'TimeoutError';
  return new ProcessError(expired ? 'timeout' : 'cancelled');
}
