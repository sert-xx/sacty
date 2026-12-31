import type { Api } from '@/lib/api';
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

export function tokenProblem(token: string): string {
  if (token.length < 24) return '管理トークンを 24 文字以上で入力してください。';
  if (!/^[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]$/.test(token))
    return '管理トークンに使えない文字が含まれています。';
  return '';
}

export interface Failure {
  message: string;
  // 管理用認証の入力からやり直す。
  denied: boolean;
  // 最新の版を読み直すまで、同じ内容を進めない。
  stale: boolean;
}

// read は現在の規約の表示、check は書き込みのない管理操作、save は Git への書き込み。
export function describeFailure(error: unknown, phase: 'read' | 'check' | 'save'): Failure {
  const status = statusOf(error);
  // 応答を確認できない例外は、内部の文面を画面に出さない。
  const message = status && error instanceof Error ? sentence(error.message) : '';
  if (phase !== 'read' && status === 403)
    return {
      message: `${message}管理トークンを入力し直してください。`,
      denied: true,
      stale: false,
    };
  if (phase === 'save' && (!status || status >= 500))
    return {
      message: '保存の結果を確認できませんでした。保存先の Git と PR を確認し、最新の版を読み直してください。',
      denied: false,
      stale: true,
    };
  return {
    message: message || '応答を確認できませんでした。接続を確認して、もう一度お試しください。',
    denied: false,
    stale: phase !== 'read' && status === 409,
  };
}

export function statusOf(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('status' in error)) return 0;
  return typeof error.status === 'number' ? error.status : 0;
}

export function sentence(message: string): string {
  return !message || /[。！？]$/.test(message) ? message : `${message}。`;
}
