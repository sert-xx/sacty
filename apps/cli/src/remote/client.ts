import { ApplicationError, callPort } from '@sacty/application/errors';
import { checkUrl, type Secrets, systemSecret } from '@sacty/config/secrets';
import { parseJson } from '@sacty/contracts/json';

import { invalid } from '../extra/arguments.js';

export interface RemoteOptions {
  /** The origin of the service, without a path. */
  server: string;
  // References, never values. Empty if not set.
  accessRef: string;
  adminRef: string;
  /** Only for an HTTPS entry that expects a token of its own. */
  identityRef: string;
}

/** What a call sends besides its path. */
export interface Payload {
  body: unknown;
  /** Identifies a request that is sent again. */
  key?: string;
}

const maxResponse = 16 * 1024 * 1024;
// Longer than the service itself works on one request.
const timeoutMs = 165_000;

export class RemoteClient {
  readonly #base: string;
  readonly #token: string;
  readonly #options: RemoteOptions;
  readonly #secret: Secrets;

  get administrative(): boolean {
    return this.#options.adminRef !== '';
  }
  private constructor(base: string, token: string, options: RemoteOptions, secret: Secrets) {
    this.#base = base;
    this.#token = token;
    this.#options = options;
    this.#secret = secret;
  }

  static async connect(options: RemoteOptions, secret: Secrets = systemSecret): Promise<RemoteClient> {
    const base = options.server.replace(/\/$/, '');
    if (!checkUrl(base) || !/^https?:\/\/[^/]+$/.test(base)) {
      throw invalid('遠隔接続には HTTPS またはローカル HTTP のオリジンを指定してください');
    }
    if (options.accessRef === '') {
      throw invalid('遠隔接続には -access-ref で接続トークンの参照を指定してください');
    }
    return new RemoteClient(base, await callPort(() => secret(options.accessRef)), options, secret);
  }

  /** The service is trusted to answer in the form of its contract. Its content is still only data. */
  async call<T>(path: string, signal: AbortSignal | undefined, payload?: Payload): Promise<T> {
    const headers = await this.#headers(path, payload);
    const limit = AbortSignal.timeout(timeoutMs);
    let status: number;
    let marked: boolean;
    let text: string;
    try {
      const response = await fetch(`${this.#base}/api/${path}`, {
        method: payload === undefined ? 'GET' : 'POST',
        headers,
        body: payload === undefined ? undefined : JSON.stringify(payload.body),
        // Another address must never receive the tokens.
        redirect: 'manual',
        signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      });
      status = response.status;
      marked = response.headers.get('x-sacty-error') === '1';
      text = await readBody(response);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ApplicationError) throw error;
      // The request may have taken effect, and the cause can contain the address.
      throw new ApplicationError(
        'external',
        '遠隔サービスから応答を受け取れません。接続先と操作の履歴を確認してください',
      );
    }
    if (status < 200 || status >= 300) {
      throw new ApplicationError(marked ? codeOf(status) : 'external', explain(status, text));
    }
    return decode(text) as T;
  }

  async #headers(path: string, payload: Payload | undefined): Promise<Headers> {
    const { adminRef, identityRef } = this.#options;
    const values: Record<string, string> = {};
    if (this.#base.startsWith('https:')) {
      // The entry in front of the service can need Authorization for itself.
      values['X-Kouba-Token'] = this.#token;
      if (identityRef !== '') values['Authorization'] = `Bearer ${await this.#resolve(identityRef)}`;
    } else {
      values['Authorization'] = `Bearer ${this.#token}`;
    }
    if (path.startsWith('admin/')) {
      if (adminRef === '') {
        throw invalid(
          '自動受付の管理、Git への提案、プロジェクトの設定の表示には、-admin-ref で管理用トークンの参照を指定してください',
        );
      }
      values['X-Kouba-Admin'] = await this.#resolve(adminRef);
    }
    if (payload !== undefined) values['Content-Type'] = 'application/json';
    if (payload?.key) values['Idempotency-Key'] = payload.key;
    try {
      return new Headers(values);
    } catch {
      // The cause quotes the value.
      throw invalid('-key と接続用トークンには半角の英数字と記号だけを使ってください');
    }
  }

  #resolve(ref: string): Promise<string> {
    return callPort(() => this.#secret(ref));
  }
}

async function readBody({ body }: Response): Promise<string> {
  if (body === null) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxResponse) {
      throw new ApplicationError(
        'external',
        '遠隔サービスの応答が大きすぎます。操作の履歴を画面で確認してください',
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function decode(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    throw new ApplicationError('external', '遠隔サービスの応答を確認できません。接続先と版を確認してください');
  }
}

/**
 * Only for an answer with the mark of the service. If it refuses a request, the
 * request has had no effect. After any other failure, that stays unknown.
 */
function codeOf(status: number): 'invalid' | 'conflict' | 'external' {
  if (status < 400 || status >= 500) return 'external';
  return status === 409 ? 'conflict' : 'invalid';
}

/** The service explains a failure to people. Anything in front of it does not. */
function explain(status: number, text: string): string {
  try {
    const failure = parseJson(text);
    if (typeof failure === 'object' && failure !== null && 'error' in failure) {
      const { error } = failure;
      if (typeof error === 'string' && error !== '') return error;
    }
  } catch {
    // Not an answer of the service.
  }
  return `遠隔サービスから HTTP ${status} が返りました。接続先を確認してください`;
}
