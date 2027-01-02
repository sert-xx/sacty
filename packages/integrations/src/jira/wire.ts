import type { JiraSite } from '@sacty/contracts/automation';
import type { Secrets } from '@sacty/config/secrets';
import { outbound } from '@sacty/system/outbound';
import { parseJson } from '@sacty/contracts/json';

export type Row = Record<string, unknown>;
export function bad(): never {
  throw new Error('Jira の応答から必要な情報を確認できません');
}
export function row(input: unknown): Row {
  return !input || typeof input !== 'object' || Array.isArray(input) ? bad() : (input as Row);
}
export function value(input: unknown): string {
  return typeof input === 'string' && input.trim() ? input : bad();
}
export function rows(input: unknown): Row[] {
  return Array.isArray(input) ? input.map(row) : bad();
}
export function account(site: JiraSite, who: unknown): string {
  const user = row(who);
  return value(site.edition === 'cloud' ? user.accountId : (user.key ?? user.name));
}
export class JiraDenied extends Error {
  readonly code = 'refused';
  constructor(status: number) {
    super(
      status === 429
        ? 'Jira の利用上限です。次の確認まで待機します'
        : 'Jira が操作を拒否しました。接続、資格、権限、対象を確認してください（HTTP ' + status + '）',
    );
  }
}
async function decode(response: Response): Promise<Row> {
  if (!response.body) bad();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 8 * 1024 * 1024) {
      await reader.cancel();
      bad();
    }
    chunks.push(value);
  }
  return row(parseJson(Buffer.concat(chunks).toString('utf8')));
}
export type Request = (path: string, body?: object) => Promise<Row>;
export function client(site: JiraSite, secrets: Secrets, signal?: AbortSignal): Request {
  const cloud = site.edition === 'cloud';
  const base = site.proxy ? site.proxy + new URL(site.url).pathname.replace(/\/+$/, '') : site.url;
  const path = base + '/rest/api/' + (cloud ? '3' : '2');
  let auth: Promise<string> | undefined;
  return async (suffix, body) => {
    signal?.throwIfAborted();
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
        'content-type': 'application/json',
      };
      if (!site.proxy) {
        if (!site.token) return bad();
        const token = await (auth ??= secrets(site.token));
        if (!token || /[\0\r\n]/.test(token)) bad();
        headers.authorization = cloud
          ? 'Basic ' + Buffer.from(site.email + ':' + token).toString('base64')
          : 'Bearer ' + token;
      }
      const response = await outbound(
        'jira',
        site.url,
        () => {
          const timeout = AbortSignal.timeout(15_000);
          return fetch(path + suffix, {
            method: body ? 'POST' : 'GET',
            headers,
            redirect: 'error',
            body: body ? JSON.stringify(body) : undefined,
            signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
          });
        },
        { signal },
      );
      if (!response.ok) {
        await response.body?.cancel();
        if ([400, 401, 403, 404, 405, 409, 413, 415, 422, 429].includes(response.status))
          throw new JiraDenied(response.status);
        bad();
      }
      return await decode(response);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof JiraDenied) throw error;
      // Response bodies, authentication references and transport errors never reach the client.
      return unavailable();
    }
  };
}

function unavailable(): never {
  throw new Error('Jira に接続できないか、完全な応答を取得できません。認証参照と接続先を確認してください');
}

/** Cloud returns an Atlassian Document Format tree. Links and embedded documents are never fetched. */
export function prose(input: unknown, depth = 0): string {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (depth > 48) bad();
  if (Array.isArray(input)) return input.map((part) => prose(part, depth + 1)).join('\n');
  const node = row(input);
  if (node.type === 'hardBreak') return '\n';
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'mention' && node.attrs) return String(row(node.attrs).text ?? '');
  if (node.type === 'inlineCard') return '[リンク]';
  if (!Array.isArray(node.content)) return typeof node.value === 'string' ? node.value : '';
  return node.content.map((child) => prose(child, depth + 1)).join(node.type === 'paragraph' ? '' : '\n');
}
export function document(text: string) {
  return {
    type: 'doc',
    version: 1,
    content: text
      .split('\n')
      .map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
  };
}
