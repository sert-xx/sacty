import assert from 'node:assert/strict';

import { newId } from '@sacty/contracts/digest';
import type { Spec } from '@sacty/contracts/job';
import { canonicalJson } from '@sacty/contracts/json';

import { protocolHeaders } from './client.js';
import type { Call, Client } from './client.js';

const { Host, 'Content-Type': contentType } = protocolHeaders;
const ensure = { path: '/v2/ensure', body: '{}' };

/** ブラウザやほかの版のクライアントが送り得る要求。 */
const foreign: Record<string, Call> = {
  Origin: { ...ensure, headers: { ...protocolHeaders, Origin: 'null' } },
  'Sec-Fetch-Site': { ...ensure, headers: { ...protocolHeaders, 'Sec-Fetch-Site': 'cross-site' } },
  'Content-Type の違い': { ...ensure, headers: { ...protocolHeaders, 'Content-Type': 'text/plain' } },
  版の省略: { ...ensure, headers: { Host, 'Content-Type': contentType } },
  版の重複: { ...ensure, headers: { ...protocolHeaders, 'X-Kouba-Protocol': ['2', '1'] } },
  'Host の違い': { ...ensure, headers: { ...protocolHeaders, Host: 'example.org' } },
  GET: { method: 'GET', path: ensure.path },
};

const malformed: Record<string, Call> = {
  '途中で終わる JSON': { path: '/v2/inspect', body: '{' },
  'オブジェクトでない JSON': { path: '/v2/inspect', body: 'null' },
  必須項目の不足: ensure,
  未知の操作: { path: '/v2/unknown', body: '{}' },
};

/** どの Manager にも登録されていない名前。 */
export const unregisteredImage = 'sacty-v2-contract.invalid/unregistered:none';

/** 環境を作る前に拒否すべき要求だけを送る。コンテナは起動しない。 */
export async function checkProtocol(client: Client): Promise<void> {
  // 応答の不備や切断でも、どの入力で失敗したかを示す。
  const refused = async (name: string, call: Call, status: number, error: string): Promise<void> => {
    try {
      assert.deepEqual(await client.send(call), { status, body: { error } });
    } catch (cause) {
      throw new Error(`${name}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
  };
  for (const [name, call] of Object.entries(foreign)) await refused(name, call, 403, 'access');
  for (const [name, call] of Object.entries(malformed)) await refused(name, call, 400, 'invalid');
  const spec: Spec = {
    runtime: newId(),
    id: newId(),
    image: unregisteredImage,
    stage: 'verify',
    ttl_seconds: 5,
  };
  await refused('未登録のイメージ', { ...ensure, body: canonicalJson({ spec }) }, 403, 'access');
}
