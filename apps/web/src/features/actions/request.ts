import { ApiError, type Api } from '@/lib/api';
import { read, say, type Text, text } from '@/lib/locale';
import type { ActionInput, ActionKind, Brief, TaskMode } from '@/lib/types';
import type { DirectionKind, Target, TextKind } from './contract';
import type { DirectionInput, UnsentInput, UnsentStore } from './unsent';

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

// 送信前の入力の不足。何も送っていない。案内を出したまま言語を替えても読めるよう、対訳のまま持つ。
export class InputError extends Error {
  readonly note: Text | string;
  constructor(note: Text | string) {
    super(read(note));
    this.note = note;
  }
}

const NOT_SENT = text(
  '確認中にタスクが更新されたため、送信していません。',
  'This task was updated while you were reviewing it, so nothing was sent.',
);

// 開いたときの版と今の版が違う。何も送っていない。
export class StaleTaskError extends Error {
  readonly status = 409;
  constructor() {
    super(read(NOT_SENT));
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

// opened は人が内容を確認した版、live は画面が持つ最新の版。
export function isStale(opened: Target, live: Target): boolean {
  return opened.id !== live.id || opened.revision !== live.revision;
}

// 版が進んでいたら送らず、古い判断を新しい内容や別のタスクに適用しない。
// 同時の更新はサーバーが revision で拒否する。
export async function sendAction(
  api: Api,
  opened: Target,
  live: Target,
  kind: ActionKind,
  fields?: ActionFields,
): Promise<Target> {
  if (isStale(opened, live)) throw new StaleTaskError();
  return api.post<Target>(
    `/api/tasks/${encodeURIComponent(opened.id)}/actions`,
    actionBody(opened, kind, fields),
  );
}

export interface TextRequest {
  api: Api;
  store: UnsentStore;
  opened: Target;
  live: Target;
  kind: TextKind;
  question: Text | string;
  input: DirectionInput;
}

export interface DirectionRequest extends TextRequest {
  kind: DirectionKind;
}

// 文章を添える操作を送る。受理されたら残した入力を消し、応答がなければ「受領を確認できない入力」として残す。
// 送っていないか断られたことが確かなら、送る前の扱いに戻す。
export async function sendText(request: TextRequest, fields: ActionFields): Promise<Target> {
  const { api, store, opened, live, kind, question, input } = request;
  const { id, revision } = opened;
  const entry: UnsentInput = { ...input, revision, question };
  const before = store.get(id, kind);
  // 応答を待つ間に開き直しても、まだ送っていない書きかけには見せない。
  if (input.note) store.keep(id, kind, entry);
  const sent = store.get(id, kind);
  // 待つ間に開き直して書いた入力は、この送信の結果で変えない。
  const untouched = () => store.get(id, kind) === sent;
  let updated: Target;
  try {
    updated = await sendAction(api, opened, live, kind, fields);
  } catch (error) {
    if (!isUncertain(error) && untouched()) {
      // 先の送信の受領が不明なら、今回が断られても、不明なまま残す。
      if (before && !before.draft) store.keep(id, kind, before);
      else store.discard(id, kind);
      store.write(id, kind, entry);
    }
    throw error;
  }
  if (untouched()) store.discard(id, kind);
  return updated;
}

export const NOTE_MISSING = text('内容を入力してください。', 'Enter your message.');

export async function sendDirection(request: DirectionRequest): Promise<Target> {
  const { input } = request;
  if (input.paths?.length === 0)
    throw new InputError(
      text('変更してよいファイルを選んでください。', 'Select the files that may be changed.'),
    );
  if (!input.note) throw new InputError(NOTE_MISSING);
  return sendText(request, { note: input.note, paths: input.paths });
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

// 409 は先の送信が届いていた場合にも返る。4xx のうち 409 以外だけを「受理されていない」と扱う。
export function isUncertain(error: unknown): boolean {
  if (error instanceof InputError || error instanceof StaleTaskError) return false;
  const status = statusOf(error);
  return status === undefined || status < 400 || status >= 500 || status === 409;
}

// 文章を入力欄に戻せないときの案内。操作は選べる場合もあるので、操作を使えないとは伝えない。
const STRANDED = text(
  '今は入力欄を使えません。必要な文章は、閉じる前に写してください。',
  'The input field is not available right now. Copy any text you need before closing.',
);

const FAILED = text(
  '操作に失敗しました。状態を確認してください。',
  'The action failed. Check the task status.',
);

// 画面が作った失敗は対訳で返す。原文しかないサーバーの説明は、どちらの言語でも原文のまま使う。
export function messageOf(error: unknown, fallback: Text = FAILED): Text {
  if (error instanceof StaleTaskError) return NOT_SENT;
  let message: Text | string = '';
  if (error instanceof InputError) message = error.note;
  else if (error instanceof ApiError) message = error.text;
  else if (error instanceof Error) message = error.message;
  if (!message) return fallback;
  return typeof message === 'string' ? text(message, message) : message;
}

// 失敗の案内。知らせたまま言語を替えても読めるよう、対訳のまま返す。
// reusable は、同じ操作を開き直したときに、文章を入力欄に戻せるか。
export function failureNotice(error: unknown, keepsInput: boolean, reusable = true): Text {
  const message = messageOf(error);
  const uncertain = isUncertain(error);
  if (uncertain && keepsInput)
    return reusable
      ? text(
          '送信を確認できません。入力は残しています。一度閉じて最新の状態を確認してください。開き直すと再利用か破棄を選べます。',
          'Could not confirm that your input was sent. It has been kept. Close this dialog and check the latest status. When you reopen it, you can reuse or discard your input.',
        )
      : text(
          `送信を確認できません。${STRANDED.ja}その後、最新の状態を確認してください。`,
          `Could not confirm that your input was sent. ${STRANDED.en} Then check the latest status.`,
        );
  if (statusOf(error) === 409)
    return text(
      `${message.ja.replace(/。$/, '')}。最新の状態を確認してください。`,
      `${/[.!?。！？]$/.test(message.en) ? message.en : `${message.en}.`} Check the latest status.`,
    );
  if (!uncertain) return message;
  return text(
    '操作の結果を確認できません。もう一度操作する前に、最新の状態を確認してください。',
    'Could not confirm the result of this action. Check the latest status before trying again.',
  );
}

export const describeFailure = (error: unknown, keepsInput: boolean, reusable = true): string =>
  read(failureNotice(error, keepsInput, reusable));

const staleNote = (): string =>
  say(
    '確認中にタスクが更新されました。この内容のままでは送信できません。',
    'This task was updated while you were reviewing it. You cannot submit it as shown here.',
  );

// 開いている間に版が進んだときの案内。進んだ後の版で文章を入力欄に戻せないなら、戻れるようには案内しない。
export function describeStale(keepsInput: boolean, reusable: boolean): string {
  const stale = staleNote();
  if (!keepsInput)
    return say(
      `${stale}一度閉じて、最新の状態を確認してください。`,
      `${stale} Close this dialog and check the latest status.`,
    );
  return reusable
    ? say(
        `${stale}書いた文章は残ります。一度閉じて最新の状態を確認し、同じ操作を開き直すと、再利用か破棄を選べます。`,
        `${stale} Your text is kept. Close this dialog, check the latest status, and reopen the same action to reuse or discard it.`,
      )
    : say(`${stale}${STRANDED.ja}`, `${stale} ${STRANDED.en}`);
}

// 受理されなかった送信。kept は、失敗した時点で、書いた文章を残していたか。
export interface SendFailure {
  cause: unknown;
  kept: boolean;
}

// 送信の結果は、後から状態が変わっても言い替えない。文章を入力欄に戻せるかは変わるので、
// 次の手順だけを表示のたびに求める。
export function failureNote({ cause, kept }: SendFailure, keepsInput: boolean, reusable: boolean): string {
  return keepsInput && cause instanceof StaleTaskError
    ? describeStale(keepsInput, reusable)
    : describeFailure(cause, kept, reusable);
}

// 送信ボタンの上に並べる案内。版が進んだら、直しても送れない入力の不足には触れず、版違いを伝える。
// サーバーに送った結果は、版が進んでも隠さない。
export function formNotes(
  failure: SendFailure | undefined,
  stale: boolean,
  keepsInput: boolean,
  reusable: boolean,
): string[] {
  const moved = describeStale(keepsInput, reusable);
  if (!failure) return stale ? [moved] : [];
  const result = failureNote(failure, keepsInput, reusable);
  if (!stale) return [result];
  const { cause, kept } = failure;
  if (cause instanceof InputError || cause instanceof StaleTaskError) return [moved];
  // 受領が不明な文章の案内には、閉じて確かめる手順がすでにある。
  return [result, kept && isUncertain(cause) ? staleNote() : moved];
}

export function patchPath(taskId: string, digest: string): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/patch?digest=${encodeURIComponent(digest)}`;
}
