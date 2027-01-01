import type { ManagerErrorCode } from '@sacty/contracts/backend';
import type { Spec, Status } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { validateStatus } from '@sacty/domain/job';

import { executionCode } from '../ports.js';
import type { Dependencies } from '../service.js';
import { problem, type Transition } from '../transitions.js';
import { activeAttempt } from './turn.js';

/** Longer than any single operation of a backend, in milliseconds. */
const callLimit = 75_000;
const maxRetries = 3;

/** The backend failed, unlike the store, the settings or this program. Its message can be shown. */
export class ExecutionFailure extends Error {
  /** Only `unavailable` is worth another attempt. */
  readonly code: ManagerErrorCode;

  constructor(code: ManagerErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ExecutionFailure';
    this.code = code;
  }
}

export function unusableReply(cause?: unknown): ExecutionFailure {
  return new ExecutionFailure('invalid', '実行先の応答が契約に一致しません', { cause });
}

/** Nothing may be adopted from such an environment or sent to it. */
export function foreignEnvironment(): ExecutionFailure {
  return new ExecutionFailure('conflict', '実行環境が記録した試行と一致しません。変更せず停止しました');
}

/**
 * Runs one operation of a backend, which has to end with the given signal. The
 * time limit is a failure of the backend. An interruption by the caller stays
 * one, because it says nothing about the attempt.
 */
export async function callBackend<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal | undefined,
  limit = callLimit,
): Promise<T> {
  const timeout = AbortSignal.timeout(limit);
  try {
    return await operation(signal === undefined ? timeout : AbortSignal.any([signal, timeout]));
  } catch (error) {
    signal?.throwIfAborted();
    const code = executionCode(error);
    if (code !== undefined && error instanceof Error) {
      throw new ExecutionFailure(code, error.message, { cause: error });
    }
    const message = '実行先と通信できません。接続設定と稼働状況を確認してください';
    throw new ExecutionFailure('unavailable', message, { cause: error });
  }
}

/** Accepts a status only for this attempt and, once observed, only from the same environment. */
export function confirmStatus(status: Status, { id, instance, runtime }: Spec): Status {
  try {
    validateStatus(status, id);
  } catch (error) {
    throw unusableReply(error);
  }
  const { phase, instance: observed } = status;
  const answered = phase === 'ready' || phase === 'running' || phase === 'finished';
  if (runtime !== undefined && answered && (observed === undefined || observed !== (instance ?? observed))) {
    throw foreignEnvironment();
  }
  return status;
}

/**
 * Plans the next contact after a failure of the backend, or stops. A stopped
 * removal keeps the attempt and the state that follows it, so that a person can
 * repeat the removal without repeating the work.
 */
export function faulted(
  { now }: Pick<Dependencies, 'now'>,
  task: Task,
  { code, message }: Pick<ExecutionFailure, 'code' | 'message'>,
): Transition {
  const next = structuredClone(task);
  const active = activeAttempt(next);
  const faults = (active.faults ?? 0) + 1;
  if (code === 'unavailable' && faults <= maxRetries) {
    active.faults = faults;
    active.not_before = now() + 1000 * 2 ** (faults - 1);
    const detail = `${message}。再照合 ${faults}/${maxRetries}`;
    return { next, change: { event: { kind: 'reconnecting', detail } } };
  }
  if (task.state === 'cleaning' || task.state === 'stopping') {
    next.state = 'blocked';
    delete active.faults;
    delete active.not_before;
    const detail = `${message}。実行環境の終了を確認してから片付けを再開してください。`;
    return { next, change: { event: { kind: 'cleanup_blocked', detail } } };
  }
  const sent = active.dispatched ? '送信済みのため、次の試行には人の判断が必要です。' : '';
  return problem(task, { code: 'backend', message: `${message}。${sent}` });
}
