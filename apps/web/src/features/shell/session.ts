import type { Api } from '@/lib/api';
import type { Creator } from '@/lib/types';
import { creatorKey } from './model';

// login は認証の入口でログインした利用者の接続で、画面はトークンを持たない。
export type Access = { kind: 'token'; token: string } | { kind: 'login'; user: Creator };

// epoch は接続ごとに変わる。画面はこの値で作り直すので、前の接続の内容は残らない。
export type Session =
  | { phase: 'starting'; epoch: number }
  | { phase: 'locked'; epoch: number; message: string; login: boolean }
  | { phase: 'open'; epoch: number; access: Access };

export type SessionEvent =
  | { type: 'open'; access: Access }
  | { type: 'renew'; epoch: number }
  | { type: 'lock'; message: string; epoch?: number };

export function nextSession(session: Session, event: SessionEvent): Session {
  if (event.type === 'open') {
    if (session.phase === 'open' && sameAccess(session.access, event.access)) return session;
    return { phase: 'open', epoch: session.epoch + 1, access: event.access };
  }
  // 前の接続から遅れて届いた通知で、今の接続を変えない。
  if (event.epoch !== undefined && event.epoch !== session.epoch) return session;
  if (event.type === 'renew') {
    return session.phase === 'open' ? { ...session, epoch: session.epoch + 1 } : session;
  }
  if (session.phase === 'locked') return session;
  const login = session.phase === 'open' && session.access.kind === 'login';
  return { phase: 'locked', epoch: session.epoch + 1, message: event.message, login };
}

function sameAccess(a: Access, b: Access): boolean {
  if (a.kind === 'token') return b.kind === 'token' && a.token === b.token;
  return b.kind === 'login' && creatorKey(a.user) === creatorKey(b.user);
}

// ログインとトークンは併用できない。HTTPS の接続先では、ログイン済みかを先に確かめる。
export async function findAccess(
  token: string,
  secure: boolean,
  fetchLogin: () => Promise<Creator>,
): Promise<SessionEvent> {
  let message = '';
  if (secure) {
    try {
      return { type: 'open', access: { kind: 'login', user: await fetchLogin() } };
    } catch (error) {
      message = messageOf(error);
    }
  }
  return token ? { type: 'open', access: { kind: 'token', token } } : { type: 'lock', message };
}

const storageKey = 'sacty-v2-token';

export function loadToken(): string {
  try {
    return window.sessionStorage.getItem(storageKey) ?? '';
  } catch {
    return '';
  }
}

// 保存できない環境でも、このページを開いている間は使える。
export function saveToken(token: string): void {
  try {
    window.sessionStorage.setItem(storageKey, token);
  } catch {
    // 再読み込み後にもう一度接続してもらう。
  }
}

export function clearToken(): void {
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // 保存できない環境には消すものもない。
  }
}

export function keyFromHash(hash: string): { found: boolean; key: string } {
  const key = new URLSearchParams(hash.replace(/^#/, '')).get('key');
  return { found: key !== null, key: key?.trim() ?? '' };
}

export function taskFromSearch(search: string): string | null {
  const id = new URLSearchParams(search).get('task') ?? '';
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

export function showTaskInAddress(id: string | null): void {
  const { pathname, search } = window.location;
  const query = id ? `?task=${encodeURIComponent(id)}` : '';
  if (query !== search) window.history.replaceState(null, '', pathname + query);
}

// 最初の置き換えで、トークンをアドレス欄と履歴からすぐに外す。Next.js のルーターは
// 起動時の URL を覚えていて後から書き戻すため、起動が済んでから同じ URL を伝え直す。
export function removeHash(): void {
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, '', pathname + search);
  window.setTimeout(() => {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, 0);
}

export function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

export function messageOf(error: unknown): string {
  if (statusOf(error) !== undefined && error instanceof Error && error.message) return error.message;
  return '通信できませんでした。接続先を確認してください。';
}

// 子の画面が行う操作も含め、認証切れをここで一度だけ拾う。403 は規約の管理用
// トークンの誤りでも返るため、画面全体の接続は切らない。
export function guardApi(api: Api, denied: (message: string) => void): Api {
  async function watch<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      if (statusOf(error) === 401) denied(messageOf(error));
      throw error;
    }
  }
  return {
    ...api,
    get: <T>(path: string, options?: Parameters<Api['get']>[1]) => watch(api.get<T>(path, options)),
    post: <T>(path: string, body: unknown, options?: Parameters<Api['post']>[2]) =>
      watch(api.post<T>(path, body, options)),
    text: (path: string, options?: Parameters<Api['text']>[1]) => watch(api.text(path, options)),
  };
}
