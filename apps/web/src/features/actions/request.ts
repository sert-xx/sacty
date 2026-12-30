import type { Api } from '@/lib/api';
import type { ActionInput, ActionKind, Brief, TaskMode } from '@/lib/types';
import type { DirectionKind, Target } from './contract';
import type { DirectionInput, UnsentStore } from './unsent';

export type AmendRequest = 'review' | 'needed' | 'now';

export interface ActionFields {
  note?: string;
  brief?: Brief;
  paths?: string[];
  mode?: TaskMode;
  criterion?: string;
  replace?: number;
  implement?: AmendRequest;
}

// 送信前の入力の不足。何も送っていない。
export class InputError extends Error {}

// 開いたときの版と今の版が違う。何も送っていない。
export class StaleTaskError extends Error {
  readonly status = 409;
  constructor() {
    super('確認中にタスクが更新されたため、送信していません。');
  }
}

// 使わない項目は undefined のままにし、JSON にしたときに消す。
export function actionBody(target: Target, kind: ActionKind, fields: ActionFields = {}): ActionInput {
  return {
    kind,
    note: fields.note ?? '',
    revision: target.revision,
    brief: fields.brief,
    revision_paths: fields.paths,
    mode: fields.mode,
    implement_if_needed: fields.implement === 'needed' || undefined,
    implement_now: fields.implement === 'now' || undefined,
    criterion: fields.criterion,
    replace: fields.replace,
  };
}

// opened は人が内容を確認した版、live は画面が持つ最新の版。版が進んでいたら送らず、
// 古い判断を新しい内容や別のタスクに適用しない。同時の更新はサーバーが revision で拒否する。
export async function sendAction(
  api: Api,
  opened: Target,
  live: Target,
  kind: ActionKind,
  fields?: ActionFields,
): Promise<Target> {
  if (opened.id !== live.id || opened.revision !== live.revision) throw new StaleTaskError();
  return api.post<Target>(
    `/api/tasks/${encodeURIComponent(opened.id)}/actions`,
    actionBody(opened, kind, fields),
  );
}

export interface DirectionRequest {
  api: Api;
  store: UnsentStore;
  opened: Target;
  live: Target;
  kind: DirectionKind;
  question: string;
  input: DirectionInput;
}

export async function sendDirection(request: DirectionRequest): Promise<Target> {
  const { api, store, opened, live, kind, question, input } = request;
  if (input.paths?.length === 0) throw new InputError('変更してよいファイルを選んでください。');
  if (!input.note) throw new InputError('内容を入力してください。');
  let updated: Target;
  try {
    updated = await sendAction(api, opened, live, kind, input);
  } catch (error) {
    store.keep(opened.id, kind, { ...input, revision: opened.revision, question });
    throw error;
  }
  store.discard(opened.id, kind);
  return updated;
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

// 409 は先の送信が届いていた場合にも返る。4xx のうち 409 以外だけを「受理されていない」と扱う。
export function isUncertain(error: unknown): boolean {
  if (error instanceof InputError) return false;
  const status = statusOf(error);
  return status === undefined || status < 400 || status >= 500 || status === 409;
}

export function describeFailure(error: unknown, keepsInput: boolean): string {
  const message =
    error instanceof Error && error.message ? error.message : '操作に失敗しました。状態を確認してください。';
  if (!isUncertain(error)) return message;
  if (keepsInput)
    return '送信を確認できません。入力は残しています。一度閉じて最新の状態を確認してください。開き直すと再利用か破棄を選べます。';
  if (statusOf(error) === 409) return `${message.replace(/。$/, '')}。最新の状態を確認してください。`;
  return '操作の結果を確認できません。もう一度操作する前に、最新の状態を確認してください。';
}

export function patchPath(taskId: string, digest: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/patch?digest=${encodeURIComponent(digest)}`;
}
