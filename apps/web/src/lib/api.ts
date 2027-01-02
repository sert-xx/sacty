// 画面からサーバーへの唯一の通信路。応答の型は types.ts の先頭の一覧を参照。

import { read, text, type Text } from './locale';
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
 * message は、失敗した時点の言語で、そのまま利用者に表示できる。
 * status が 0 なら有効な応答を確認できていない。POST は処理済みの可能性がある。
 */
export class ApiError extends Error {
  readonly status: number;
  /** 画面に残す案内に使う。描画のたびに read で解決すれば、言語の切り替えに追従する。 */
  readonly text: Text | string;

  constructor(status: number, message: Text | string) {
    super(read(message));
    this.name = 'ApiError';
    this.status = status;
    this.text = message;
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
  throw new ApiError(
    401,
    text(
      'ログイン中の利用者を確認できません。画面を再読み込みしてください。',
      'Sacty could not confirm who is signed in. Reload the page.',
    ),
  );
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
    throw new ApiError(
      412,
      text(
        '利用者を確認できないため、送信していません。もう一度操作してください。',
        'Nothing was sent, because Sacty could not confirm who is signed in. Try again.',
      ),
    );
  }
  if (current.id !== user.id) throw new ApiError(401, userChangedText);
}

// ほかの操作を送っている途中のこともあるので、「送信していない」とは言い切らない。
export const userChanged =
  'ログイン中の利用者が替わったため、前の画面を閉じました。書きかけの内容は残していません。直前の操作は処理済みの場合があります。送り直す前に、依頼の一覧で確認してください。';

/** userChanged の対訳。画面に出すときはこちらを使う。 */
export const userChangedText = text(
  userChanged,
  'The signed-in user changed, so the previous screen was closed. Unsent input was not kept. Your last action may already have been processed. Check the task list before sending it again.',
);

const loginExpired = text(
  'ログインの有効期限が切れています。画面を再読み込みしてログインし直してください。',
  'Your sign-in has expired. Reload the page and sign in again.',
);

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
    if (response.status === 412 && payload?.actor !== undefined) throw new ApiError(401, userChangedText);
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
    throw new ApiError(
      0,
      text(
        '起動時に表示された URL または HTTPS の接続先から開いてください。',
        'Open Sacty from the URL shown at startup or from its HTTPS address.',
      ),
    );
  }
  if (path.startsWith('/api/')) {
    const url = new URL(path, origin);
    if (url.origin === origin && url.pathname === path.split('?')[0] && !url.hash) return url;
  }
  throw new ApiError(
    0,
    text(
      '要求先を確認できません。画面を更新してください。',
      'The request address could not be verified. Reload the page.',
    ),
  );
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

const tokenRequired = text(
  '起動時の URL または接続トークンが必要です。',
  'The URL shown at startup or a connection token is required.',
);
const tokenMalformed = text(
  '接続トークンの形式を確認してください。',
  'Check the format of the connection token.',
);
const adminMalformed = text('管理トークンの形式を確認してください。', 'Check the format of the admin token.');

function credentials(url: URL, token: string | null, admin: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (token !== null) {
    if (!token) throw new ApiError(401, tokenRequired);
    if (!isHeaderValue(token)) throw new ApiError(401, tokenMalformed);
    // HTTPS では認証の入口が Authorization を使うため、専用のヘッダーで送る。
    if (url.protocol === 'https:') headers['X-Kouba-Token'] = token;
    else headers.Authorization = `Bearer ${token}`;
  }
  if (admin) {
    if (!isHeaderValue(admin)) throw new ApiError(403, adminMalformed);
    headers['X-Kouba-Admin'] = admin;
  }
  return headers;
}

function requestKey(key: string): string {
  if (key.length > 160 || !isHeaderValue(key)) {
    throw new ApiError(
      0,
      text(
        '依頼を識別できません。入力を控えて画面を開き直してください。',
        'This task could not be identified. Copy your input, then reopen the page.',
      ),
    );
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
      return new ApiError(status, leaked ? fallbackMessage(status) : explanation(status, message));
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

/** Keep the original for Japanese and for conflict detection. Never embed it in English guidance. */
function explanation(status: number, original: string): Text {
  const reason = diagnosticAdvice.find((entry) => original.endsWith(entry.ja));
  if (reason) return text(original, reason.en);
  return text(original, /[ぁ-ヿ一-鿿々]/u.test(original) ? refusalLead(status) : original);
}

// Older servers return only a message. Match the known diagnostic, never infer access from a status.
const diagnosticAdvice = [
  text(
    'その依頼は取り消されているため、続けられません。指定した作業環境で進めるなら、Issue を指定せずに内容を書いて依頼してください',
    'This issue already has a canceled task. Write a new request without importing the issue to use the selected environment.',
  ),
  text(
    'その依頼を続けるなら、作業環境の指定を外してください。指定した作業環境で進めるなら、Issue を指定せずに内容を書いて依頼してください',
    'This issue already has a task. Choose the environment automatically to open it, or write a new request without importing the issue to use the selected environment.',
  ),
  text('起動時に表示された URL から接続してください', 'Connect using the URL shown when Sacty started.'),
  text('接続トークンを確認してください', 'Check your connection token and try again.'),
  text(
    '外部サービスの登録や更新許可が変わりました。依頼内容を確認してください',
    'A service registration or permission changed. Refresh and review access before submitting again.',
  ),
  text(
    '外部サービスの資料を読み取れません。URL と読み取り権限を確認してください',
    'The linked content could not be read. Check the URL and the connection’s read access.',
  ),
  text(
    '外部資料が大きすぎます。リンクを絞ってください',
    'The linked content is too large. Include fewer links.',
  ),

  text(
    '認証できません。運用設定の認証情報または SSH エージェントと、読取の権限を確認してください',
    'Git authentication failed. Check the repository URL, your configured credentials or SSH agent, and read access to the project repository.',
  ),
  text(
    'この取得元は許可されていません。運用設定の git_access を確認してください',
    'This Git source is not allowed. Check git_access in the operational settings.',
  ),
  text(
    '見つかりません。場所と読取の権限を確認してください',
    'The source could not be found. Check the repository URL and read access.',
  ),
  text(
    '指定した版がありません。ブランチ、タグ、コミットを確認してください',
    'The requested revision could not be found. Check the branch, tag, or commit.',
  ),
] as const;

function refusalLead(status: number): string {
  switch (status) {
    case 400:
      return 'Sacty could not accept this request. Check what you entered or selected.';
    case 401:
      return 'Sacty could not verify your connection. Reconnect or sign in again.';
    case 403:
      return 'Sacty did not allow this request. Check your permissions and how you are connected.';
    case 404:
      return 'Sacty could not find what you requested. Refresh to see what is available.';
    case 409:
      return 'This request conflicts with the current state. Check the latest state before trying again.';
    case 413:
      return 'The content is too large. Split it or make it shorter.';
    case 503:
      // 連携先や保存先の問題のほか、対象の指定を直せば済む場合もある。原因を決めつけない。
      return 'Sacty could not confirm or use something this request needs. Check the current state and configuration before trying again.';
    case 504:
      return 'The request timed out or was interrupted. Check the history before trying again.';
    default:
      return 'The request failed. Check the current state.';
  }
}

function fallbackMessage(status: number): Text {
  if (status === 401)
    return text(
      '接続の有効期限または接続トークンを確認してください。',
      'Check whether your connection has expired, or check the connection token.',
    );
  if (status === 409)
    return text(
      '内容が更新されています。最新の状態を確認してください。',
      'The content has been updated. Check the latest state.',
    );
  if (status >= 500)
    return text(
      'サーバーから応答を得られませんでした。履歴を確認してください。',
      'The server did not return a usable response. Check the history.',
    );
  return text('操作に失敗しました。状態を確認してください。', 'The operation failed. Check the current state.');
}

function unconfirmed(payload: object | undefined): Text {
  return payload
    ? text(
        '応答を確認できませんでした。処理済みの場合があります。再送する前に履歴を確認してください。',
        'The response could not be confirmed. Your request may already have been processed. Check the history before sending it again.',
      )
    : text('読み込めませんでした。接続を確認してください。', 'Could not load. Check your connection.');
}

function mediaType(response: Response): string | undefined {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
}
