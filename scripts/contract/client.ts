import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { ClientRequest, IncomingMessage, OutgoingHttpHeaders } from 'node:http';

import { maxResponse } from '@sacty/contracts/job';
import type { Manifest, Request, Source, Spec, Status } from '@sacty/contracts/job';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import { validateManifest, validateStatus } from '@sacty/domain/job';

export type Operation = 'ensure' | 'inspect' | 'load' | 'submit' | 'remove';

interface Head {
  method?: 'POST' | 'GET';
  path: string;
  headers?: OutgoingHttpHeaders;
}

/**
 * node:http は GET の本文に長さを付けない。受け手は本文を次の要求として読み、
 * 契約ではなく HTTP の構文の誤りとして拒否するので、GET の本文を型で禁じる。
 */
export type Call = Head & ({ method?: 'POST'; body: string } | { method: 'GET'; body?: never });

export interface Reply {
  status: number;
  body: unknown;
}

/** 公開仕様で決まっているヘッダー。 */
export const protocolHeaders = {
  Host: 'kouba.local',
  'Content-Type': 'application/json',
  'X-Kouba-Protocol': '2',
} as const;

/**
 * 公開仕様だけを頼りに Manager と話す。製品のクライアントは使わないので、
 * 両者が同じ誤りを共有していても気付ける。接続は要求ごとに作り直す。
 */
export class Client {
  readonly #socket: string;
  readonly #signal: AbortSignal;

  constructor(socket: string, signal: AbortSignal) {
    this.#socket = socket;
    this.#signal = signal;
  }

  async send(call: Call): Promise<Reply> {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const sending = this.#open(call);
      sending.on('response', resolve);
      sending.on('error', reject);
      sending.end(call.body ?? '');
    });
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      assert.ok(size <= maxResponse, '応答が 12 MiB を超えました');
      chunks.push(chunk);
    }
    const { statusCode: status = 0, headers } = response;
    const { 'content-type': type, 'access-control-allow-origin': origin } = headers;
    const from = `${call.method ?? 'POST'} ${call.path} への HTTP ${status} の応答`;
    assert.equal(type, 'application/json', `${from}の Content-Type が不正です: ${type ?? 'なし'}`);
    assert.equal(origin, undefined, `${from}が、ほかのオリジンに読み取りを許しています`);
    return { status, body: parseJson(Buffer.concat(chunks).toString()) };
  }

  /** 要求を送り終えてから、応答を受け取らずに切断する。 */
  async abandon(operation: Operation, body: object): Promise<void> {
    const sending = this.#open({ path: `/v2/${operation}` });
    await new Promise<void>((resolve, reject) => {
      sending.on('error', reject);
      sending.end(canonicalJson(body), resolve);
    });
    sending.destroy();
  }

  async refused(operation: Operation, body: object, status: number, error: string): Promise<void> {
    const reply = await this.#post(operation, body);
    assert.deepEqual({ operation, ...reply }, { operation, status, body: { error } });
  }

  async ensure(spec: Spec): Promise<void> {
    assert.deepEqual(await this.#accepted('ensure', { spec }), {});
  }

  async remove(spec: Spec): Promise<void> {
    assert.deepEqual(await this.#accepted('remove', { spec }), {});
  }

  async inspect(spec: Spec): Promise<Status> {
    return observed(await this.#accepted('inspect', { spec }), spec);
  }

  async submit(spec: Spec, request: Request): Promise<Status> {
    return observed(await this.#accepted('submit', { spec, request }), spec);
  }

  async load(spec: Spec, source: Source): Promise<Manifest> {
    const manifest = only(await this.#accepted('load', { spec, source }), 'manifest');
    validateManifest(manifest, source);
    return manifest;
  }

  #open({ method = 'POST', path, headers = protocolHeaders }: Head): ClientRequest {
    // agent: false は接続を使い回さず、環境変数のプロキシも使わない。
    return request({ socketPath: this.#socket, agent: false, method, path, headers, signal: this.#signal });
  }

  #post(operation: Operation, body: object): Promise<Reply> {
    return this.send({ path: `/v2/${operation}`, body: canonicalJson(body) });
  }

  async #accepted(operation: Operation, body: object): Promise<unknown> {
    const reply = await this.#post(operation, body);
    assert.equal(reply.status, 200, `${operation}: ${reply.status} ${canonicalJson(reply.body)}`);
    return reply.body;
  }
}

/** 未知の項目を見逃すと、契約の食い違いに気付けない。 */
function only(value: unknown, name: string): unknown {
  assert.ok(typeof value === 'object' && value !== null);
  assert.deepEqual(Object.keys(value), [name]);
  return Object.values(value)[0];
}

function observed(body: unknown, spec: Spec): Status {
  const status = only(body, 'status');
  validateStatus(status, spec.id);
  if (status.phase === 'ready' || status.phase === 'running' || status.phase === 'finished') {
    assert.ok(status.instance !== undefined, '稼働中の環境に実体 ID がありません');
    assert.equal(status.instance, spec.instance ?? status.instance, '別の実体の状態が返されました');
  }
  return status;
}
