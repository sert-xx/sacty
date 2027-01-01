import { ApiError, type Api } from '@/lib/api';
import { locale, read, say, type Text, text } from '@/lib/locale';
import type { ContextFiles, ProjectPreview } from '@/lib/types';
import type { ContextChange, ContextEdit, ContextMaterial, EditorData } from './model';

export type ContextApi = Pick<Api, 'get' | 'post'>;

/** Git で登録した 1 件の今の内容。呼ぶたびに Git を読むので、選ばれたものだけに使う。 */
export function readPreview(
  api: Pick<Api, 'get'>,
  project: string,
  signal?: AbortSignal,
): Promise<ProjectPreview> {
  return api.get<ProjectPreview>(`/api/projects/${encodeURIComponent(project)}/preview`, { signal });
}

export function readContext(
  api: ContextApi,
  project: string,
  context: string,
  signal?: AbortSignal,
): Promise<ContextMaterial> {
  const path = `/api/contexts/${encodeURIComponent(context)}?project=${encodeURIComponent(project)}`;
  return api.get<ContextMaterial>(path, { signal });
}

// 管理トークンは呼び出しごとに受け取る。この層では保持せず、URL と本文にも入れない。
export async function openLayers(
  api: ContextApi,
  profile: string,
  admin: string,
  signal?: AbortSignal,
): Promise<EditorData> {
  const path = `/api/admin/contexts/${encodeURIComponent(profile)}`;
  const data = await api.get<ContextFiles>(path, { admin, signal });
  return { layers: data.layers ?? [], documents: data.documents ?? [] };
}

// preview を付けない要求は差分を返すだけで、Git には書き込まない。
export function previewEdit(
  api: ContextApi,
  edit: ContextEdit,
  admin: string,
  signal?: AbortSignal,
): Promise<ContextChange> {
  return api.post<ContextChange>('/api/admin/context-edit', edit, { admin, signal });
}

// 送信後の中断では書き込みを取り消せないため、signal は受け取らない。
export function saveEdit(
  api: ContextApi,
  edit: ContextEdit,
  preview: string,
  admin: string,
): Promise<ContextChange> {
  return api.post<ContextChange>('/api/admin/context-edit', { ...edit, preview }, { admin });
}

const tokenFaults = {
  short: text(
    '管理トークンを 24 文字以上で入力してください。',
    'Enter an admin token with at least 24 characters.',
  ),
  characters: text(
    '管理トークンに使えない文字が含まれています。',
    'The admin token contains characters that cannot be used.',
  ),
};

/** 管理トークンの明らかな誤り。案内を出したまま言語を替えても読めるよう、対訳のまま返す。値は含めない。 */
export function tokenFault(token: string): Text | '' {
  if (token.length < 24) return tokenFaults.short;
  return /^[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]$/.test(token) ? '' : tokenFaults.characters;
}

export const tokenProblem = (token: string): string => read(tokenFault(token));

export interface Failure {
  /** 読むたびに今の言語の文になる。状態には、この文ではなく Failure ごと持つ。 */
  readonly message: string;
  // 管理用認証の入力からやり直す。
  denied: boolean;
  // 最新の版を読み直すまで、同じ内容を進めない。
  stale: boolean;
}

/** 画面に残した案内の、今の言語の文。 */
export const noticeText = (notice: Text | Pick<Failure, 'message'> | ''): string =>
  notice && 'message' in notice ? notice.message : read(notice);

/**
 * 失敗の理由。画面側の案内は対訳で、サーバーの文は原文のまま返す。
 * 応答を確認できない例外は、内部の文面を画面に出さず、保持もしないように、空にする。
 */
export function causeOf(error: unknown): Text | string {
  if (!statusOf(error)) return '';
  if (error instanceof ApiError) return error.text;
  return error instanceof Error ? error.message : '';
}

// read は現在の規約の表示、check は書き込みのない管理操作、save は Git への書き込み。
export function describeFailure(error: unknown, phase: 'read' | 'check' | 'save'): Failure {
  const status = statusOf(error);
  const cause = causeOf(error);
  const reason = () => sentence(read(cause));
  if (phase !== 'read' && status === 403)
    return failure(
      () =>
        say(
          `${reason()}管理トークンを入力し直してください。`,
          `${reason()} Enter the admin token again.`.trim(),
        ),
      { denied: true },
    );
  if (phase === 'save' && (!status || status >= 500))
    return failure(
      () =>
        say(
          '保存の結果を確認できませんでした。保存先の Git と PR を確認し、最新の版を読み直してください。',
          'Could not confirm whether your changes were saved. Check the destination Git repository and its PRs, then reload the latest version.',
        ),
      { stale: true },
    );
  return failure(
    () =>
      reason() ||
      say(
        '応答を確認できませんでした。接続を確認して、もう一度お試しください。',
        'Could not confirm the response. Check your connection and try again.',
      ),
    { stale: phase !== 'read' && status === 409 },
  );
}

function failure(message: () => string, { denied = false, stale = false }): Failure {
  return {
    get message() {
      return message();
    },
    denied,
    stale,
  };
}

export function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('status' in error)) return 0;
  return typeof error.status === 'number' ? error.status : 0;
}

/** 続けて案内を書けるように文を閉じる。英語の画面でも、サーバーの日本語の文は句点で閉じる。 */
export function sentence(message: string): string {
  if (!message || /[。！？.!?]$/.test(message)) return message;
  const english = locale() === 'en' && !/[ぁ-んァ-ヶ一-龠]/.test(message);
  return `${message}${english ? '.' : '。'}`;
}
