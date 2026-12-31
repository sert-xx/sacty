// 画面からサーバーへの唯一の通信路。応答の型は types.ts の先頭の一覧を参照。

import type { Creator } from './types';

export interface RequestOptions {
  signal?: AbortSignal;
  /** 管理トークン。/api/admin/ 以外には送らない。保存せず、その操作の間だけ持つ。 */
  admin?: string;
  /** 新規依頼と知識案の依頼で重複を防ぐ値。同じ内容の再送には同じ値を渡す。 */
  key?: string;
}

export interface Api {
  get<T>(path: string, options?: RequestOptions): Promise<T>;
  post<T>(path: string, body: unknown, options?: RequestOptions): Promise<T>;
  text(path: string, options?: RequestOptions): Promise<string>;
}

/**
 * message はそのまま利用者に表示できる。
 * status が 0 なら有効な応答を確認できていない。POST は処理済みの可能性がある。
 */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** 接続トークンを使う接続。中断した要求は ApiError ではなく、signal の理由で失敗する。 */
export function createApi(token: string): Api {
  return connect(token);
}

/**
 * 認証の入口でログインした利用者の接続。送る資格情報は入口の Cookie だけで、画面からは利用者を名乗らない。
 * Cookie はほかのタブと共通なので、POST の直前に今の利用者を確かめ、user でなければ送らない。
 * 確かめた直後に替わる場合に備えて、POST には user の id を照合用に付け、サーバーにも確かめてもらう。
 */
export function createLoginApi(user: Creator): Api {
  const api = connect(null, user.id);
  return {
    ...api,
    async post<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
      await confirmUser(user, options.signal);
      return api.post<T>(path, body, options);
    },
  };
}

/** 認証の入口でログイン済みの利用者を返す。確認できなければ失敗する。 */
export async function fetchLogin(signal?: AbortSignal): Promise<Creator> {
  return loginCreator(await send(null, '/api/me', 'application/json', { signal }));
}

/**
 * 共有トークンのように本人を識別しない応答を、ログインした利用者として扱わない。
 * id は照合用のヘッダーで送るため、ヘッダーに書けない値も受け取らない。
 */
export function loginCreator(value: unknown): Creator {
  if (isCreator(value) && value.source === 'oidc' && isHeaderValue(value.id)) return value;
  throw new ApiError(401, 'ログイン中の利用者を確認できません。画面を再読み込みしてください。');
}

function isCreator(value: unknown): value is Creator {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value && 'name' in value && 'source' in value)) return false;
  return [value.id, value.name, value.source].every((item) => typeof item === 'string' && item !== '');
}

async function confirmUser(user: Creator, signal: AbortSignal | undefined): Promise<void> {
  let current: Creator;
  try {
    current = await fetchLogin(signal);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status === 401 || error.status === 403) throw error;
    // 本体は送っていないので、処理済みの可能性がある失敗と区別できる状態にする。
    throw new ApiError(412, '利用者を確認できないため、送信していません。もう一度操作してください。');
  }
  if (current.id !== user.id) throw new ApiError(401, userChanged);
}

// ほかの操作を送っている途中のこともあるので、「送信していない」とは言い切らない。
export const userChanged =
  'ログイン中の利用者が替わったため、前の画面を閉じました。書きかけの内容は残していません。直前の操作は処理済みの場合があります。送り直す前に、依頼の一覧で確認してください。';

const loginExpired = 'ログインの有効期限が切れています。画面を再読み込みしてログインし直してください。';

/** actor は、POST を送ってよい利用者の id。ログインした接続でだけ渡す。 */
function connect(token: string | null, actor?: string): Api {
  return {
    async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
      return (await send(token, path, 'application/json', options)) as T;
    },
    async post<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
      return (await send(token, path, 'application/json', options, { body, actor })) as T;
    },
    async text(path: string, options: RequestOptions = {}): Promise<string> {
      return (await send(token, path, 'text/plain', options)) as string;
    },
  };
}

type ReplyType = 'application/json' | 'text/plain';

/** token が null なら、認証の入口の Cookie だけで認証する。 */
async function send(
  token: string | null,
  path: string,
  expected: ReplyType,
  options: RequestOptions,
  payload?: { body: unknown; actor: string | undefined },
): Promise<unknown> {
  const url = endpoint(path);
  const admin = url.pathname.startsWith('/api/admin/') ? options.admin : undefined;
  const headers: Record<string, string> = { Accept: expected, ...credentials(url, token, admin) };
  // mode は既定のままにする。same-origin にすると、referrer を送らないこのページの
  // POST は Origin が null になり、サーバーに拒否される。
  const init: RequestInit = {
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
    // どちらも転送先へは進まない。ログインが切れた入口はログイン画面へ転送するので、
    // その場合だけ、通信の失敗と区別できるようにする。
    redirect: token === null ? 'manual' : 'error',
    referrerPolicy: 'no-referrer',
    signal: options.signal ?? null,
  };
  if (payload) {
    init.method = 'POST';
    init.body = JSON.stringify(payload.body);
    headers['Content-Type'] = 'application/json';
    if (options.key !== undefined) headers['Idempotency-Key'] = requestKey(options.key);
    if (payload.actor !== undefined) headers['If-Sacty-Actor'] = payload.actor;
  }

  try {
    const response = await fetch(url.href, init);
    if (response.type === 'opaqueredirect') throw new ApiError(401, loginExpired);
    // 付けた前提条件は利用者の照合だけなので、412 は利用者が替わったことを表す。
    if (response.status === 412 && payload?.actor !== undefined) throw new ApiError(401, userChanged);
    if (!response.ok) throw await failure(response, token, admin);
    // 認証の入口が返すログイン画面などを、成果や差分として扱わない。
    if (mediaType(response) !== expected) throw new ApiError(0, unconfirmed(payload));
    return expected === 'application/json' ? await response.json() : await response.text();
  } catch (error) {
    if (error instanceof ApiError || options.signal?.aborted) throw error;
    // 元の例外には接続先などが含まれることがあるので、表示も保持もしない。
    throw new ApiError(0, unconfirmed(payload));
  }
}

/** 同じオリジンの /api/ だけを許す。`..` や別ホストに読み替えられるパスも拒否する。 */
function endpoint(path: string): URL {
  const { origin, protocol, hostname } = globalThis.location;
  if (protocol !== 'https:' && !(protocol === 'http:' && isLoopback(hostname))) {
    throw new ApiError(0, '起動時に表示された URL または HTTPS の接続先から開いてください。');
  }
  if (path.startsWith('/api/')) {
    const url = new URL(path, origin);
    if (url.origin === origin && url.pathname === path.split('?')[0] && !url.hash) return url;
  }
  throw new ApiError(0, '要求先を確認できません。画面を更新してください。');
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

function credentials(url: URL, token: string | null, admin: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token !== null) {
    if (!token) throw new ApiError(401, '起動時の URL または接続トークンが必要です。');
    if (!isHeaderValue(token)) throw new ApiError(401, '接続トークンの形式を確認してください。');
    // HTTPS では認証の入口が Authorization を使うため、専用のヘッダーで送る。
    if (url.protocol === 'https:') headers['X-Kouba-Token'] = token;
    else headers.Authorization = `Bearer ${token}`;
  }
  if (admin) {
    if (!isHeaderValue(admin)) throw new ApiError(403, '管理トークンの形式を確認してください。');
    headers['X-Kouba-Admin'] = admin;
  }
  return headers;
}

function requestKey(key: string): string {
  if (key.length > 160 || !isHeaderValue(key)) {
    throw new ApiError(0, '依頼を識別できません。入力を控えて画面を開き直してください。');
  }
  return key;
}

function isHeaderValue(value: string): boolean {
  return /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value);
}

// サーバーが、利用者が対処できる理由を返す状態。500 は想定外の失敗なので、本文を表示しない。
const explained = new Set([400, 401, 403, 404, 409, 413, 415, 503, 504]);

/** 手前の入口や中継も同じ状態と形の JSON を返せるため、サーバーが自分の説明に付ける印で見分ける。 */
function isExplanation(response: Response): boolean {
  return (
    explained.has(response.status) &&
    response.headers.get('X-Sacty-Error') === '1' &&
    mediaType(response) === 'application/json'
  );
}

async function failure(response: Response, token: string | null, admin: string | undefined): Promise<ApiError> {
  const { status } = response;
  if (isExplanation(response)) {
    const message = errorMessage(await response.json().catch(() => null));
    if (message) {
      const leaked = [token, admin].some((secret) => secret && message.includes(secret));
      return new ApiError(status, leaked ? fallbackMessage(status) : message);
    }
  }
  // サーバーは拒否の理由を必ず返す。理由がなければ、手前の入口がログインを求めている。
  if (token === null && (status === 401 || status === 403)) return new ApiError(401, loginExpired);
  return new ApiError(status, fallbackMessage(status));
}

function errorMessage(body: unknown): string {
  if (typeof body !== 'object' || body === null || !('error' in body)) return '';
  return typeof body.error === 'string' ? body.error.trim() : '';
}

function fallbackMessage(status: number): string {
  if (status === 401) return '接続の有効期限または接続トークンを確認してください。';
  if (status === 409) return '内容が更新されています。最新の状態を確認してください。';
  if (status >= 500) return 'サーバーから応答を得られませんでした。履歴を確認してください。';
  return '操作に失敗しました。状態を確認してください。';
}

function unconfirmed(payload: object | undefined): string {
  return payload
    ? '応答を確認できませんでした。処理済みの場合があります。再送する前に履歴を確認してください。'
    : '読み込めませんでした。接続を確認してください。';
}

function mediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}
