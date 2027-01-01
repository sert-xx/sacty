import { StoreError, type StoreErrorCode } from '@sacty/contracts/store';

/** What a client has to know about a failure besides its message. */
export type FailureKind = 'invalid' | 'not_found' | 'conflict' | 'unavailable' | 'timeout' | 'internal';

export interface Failure {
  kind: FailureKind;
  /** Safe to show. It never contains internals, raw output or a secret. */
  message: string;
}

const messages = {
  invalid: '入力の項目と形式を確認してください',
  action: '現在の状態ではこの操作はできません',
  scope: '許可された対象または実行先を選んでください',
  not_ready: '検証とレビューが完了した差分はありません',
  conflict: '内容が更新されました。読み直してから、もう一度操作してください',
  reference: '同じプロジェクトの保存済み成果を ID@版 で指定してください',
  sharing:
    'この成果かその出典の引き継ぎが停止中です。参照元の共有設定とプロジェクトの読み取り範囲を確認してください',
  /** Fixed inputs or evidence are missing or differ from the task that refers to them. */
  snapshot: '固定した入力や成果を復元できません。保存先の状態とバックアップを確認してください',
  settings: '現在の設定を確認できません。設定元への接続と内容を確認してください',
  external: '連携先の結果を確認できません。接続先、認証、権限を確認してください',
} as const;

export type ApplicationErrorCode = keyof typeof messages;

const kinds: Readonly<Record<ApplicationErrorCode, FailureKind>> = {
  invalid: 'invalid',
  action: 'conflict',
  scope: 'invalid',
  not_ready: 'conflict',
  conflict: 'conflict',
  reference: 'invalid',
  sharing: 'invalid',
  snapshot: 'unavailable',
  settings: 'unavailable',
  external: 'unavailable',
};

const storeKinds: Readonly<Record<StoreErrorCode, FailureKind>> = {
  conflict: 'conflict',
  key: 'conflict',
  not_found: 'not_found',
  object_exists: 'conflict',
  too_large: 'invalid',
  damaged: 'unavailable',
  lease: 'unavailable',
  database: 'unavailable',
  address: 'unavailable',
  directory: 'unavailable',
  absent: 'unavailable',
  storage: 'unavailable',
};

/** A failure that a person can act on. Give a message only if it says more than the default. */
export class ApplicationError extends Error {
  readonly code: ApplicationErrorCode;

  constructor(code: ApplicationErrorCode, message: string = messages[code], options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApplicationError';
    this.code = code;
  }
}

export function isApplicationError(error: unknown, code?: ApplicationErrorCode): error is ApplicationError {
  return error instanceof ApplicationError && (code === undefined || error.code === code);
}

/** The only translation of an error for people. The command line and the HTTP API share it. */
export function describeFailure(error: unknown): Failure {
  if (error instanceof ApplicationError) return { kind: kinds[error.code], message: error.message };
  if (error instanceof StoreError) return { kind: storeKinds[error.code], message: error.message };
  if (isInterruption(error)) {
    return { kind: 'timeout', message: '処理の期限を超えたか、中断されました。履歴を確認してください' };
  }
  return {
    kind: 'internal',
    message: '処理を完了できませんでした。履歴を確認してから、もう一度操作してください',
  };
}

/** Applies a domain rule to the input of a person. Its explanation becomes safe to show. */
export function checkInput<T>(rule: () => T): T {
  try {
    return rule();
  } catch (error) {
    throw explain(error, 'invalid');
  }
}

/**
 * Calls a port whose failure is shown as it is. An interruption by the signal
 * stays one, and an adapter with the code `conflict` reports outdated content.
 */
export async function callPort<T>(call: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await call();
  } catch (error) {
    signal?.throwIfAborted();
    throw explain(error, 'external');
  }
}

/** Rules and adapters write their messages for people. The language and Node.js do not. */
function explain(error: unknown, code: 'invalid' | 'external'): unknown {
  if (error instanceof ApplicationError || error instanceof StoreError || isInterruption(error)) return error;
  if (!(error instanceof Error) || languageErrors.some((type) => error instanceof type)) return error;
  const cause = 'code' in error && typeof error.code === 'string' ? error.code : '';
  // Node.js and drivers quote paths and addresses in errors with codes such as ENOENT.
  const message = /^[A-Z]/.test(cause) ? undefined : error.message;
  const known = code === 'external' && cause === 'conflict' ? 'conflict' : code;
  return new ApplicationError(known, message, { cause: error });
}

const languageErrors = [TypeError, RangeError, ReferenceError, SyntaxError];

function isInterruption(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}
