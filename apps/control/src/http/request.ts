import type { IncomingMessage } from 'node:http';

import { newId } from '@sacty/contracts/digest';
import { parseJson } from '@sacty/contracts/json';
import { type Creator, StandingGroup, type TaskPosition } from '@sacty/contracts/task';
import type { Guard } from '@sacty/domain/policy/shape';

import { headerValues } from '../identity/request.js';
import { RequestError } from './reply.js';

export const maxBody = 96 * 1024;

const keyPattern = /^[\x21-\x7e](?:[\x20-\x7e]{0,158}[\x21-\x7e])?$/;
// A byte order mark stays in the text, where it is invalid JSON.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Splits the target without normalizing it, so that no other spelling of a path matches. */
export function parseTarget(target = ''): { path: string; query: URLSearchParams } {
  const mark = target.indexOf('?');
  if (mark === -1) return { path: target, query: new URLSearchParams() };
  return { path: target.slice(0, mark), query: new URLSearchParams(target.slice(mark + 1)) };
}

/** Empty if the parameter is absent. */
export function queryValue(query: URLSearchParams, name: string): string {
  const values = query.getAll(name);
  if (values.length > 1) throw new RequestError(400, '同じ条件が複数あります。1つだけ指定してください');
  return values[0] ?? '';
}

/** A place in the list, as one of its entries names it. Undefined if none is given. */
export function queryPosition(query: URLSearchParams): TaskPosition | undefined {
  const updated = queryValue(query, 'updated');
  const id = queryValue(query, 'id');
  if (updated === '' && id === '') return undefined;
  // One of them alone would silently begin elsewhere.
  if (!/^\d{1,15}$/.test(updated) || !/^[A-Za-z0-9_.-]{1,128}$/.test(id)) {
    throw new RequestError(400, '一覧の続きの位置を確認できません。一覧を読み込み直してください');
  }
  return { updated: Number(updated), id };
}

/** Undefined if none is given. */
export function queryGroup(query: URLSearchParams): StandingGroup | undefined {
  const value = queryValue(query, 'group');
  if (value === '') return undefined;
  const group = Object.values(StandingGroup).find((known) => known === value);
  if (group === undefined) throw new RequestError(400, '一覧の区分を確認してください');
  return group;
}

/**
 * The browser shares one login between its tabs. This header names the person
 * that the page was opened for. It is only compared, and never identifies anyone.
 */
export function checkActor(request: IncomingMessage, { id }: Creator): void {
  const expected = headerValues(request, 'if-sacty-actor');
  if (expected.length === 0 || (expected.length === 1 && expected[0] === id)) return;
  throw new RequestError(
    412,
    'ログイン中の利用者が画面を開いた人と異なるため、処理していません。画面を再読み込みしてください',
  );
}

/** Without a key, every request is a new one. */
export function requestKey(request: IncomingMessage, required = false): string {
  const values = headerValues(request, 'idempotency-key');
  if (values.length === 0 && !required) return newId();
  const [key = ''] = values;
  if (values.length > 1 || !keyPattern.test(key)) {
    throw new RequestError(400, 'Idempotency-Key には160文字以内の英数字か記号を1つだけ指定してください');
  }
  return key;
}

/** Reads exactly the declared fields. The rules about their content belong to the application. */
export async function readJson<T>(
  request: IncomingMessage,
  accepts: Guard<T>,
  limit: number = maxBody,
): Promise<T> {
  const types = headerValues(request, 'content-type');
  const [type = ''] = types;
  if (types.length !== 1 || type.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'JSON 形式で送信してください');
  }
  const value = decode(await readAll(request, limit));
  if (!accepts(value)) throw invalid();
  return value;
}

function decode(data: Uint8Array): unknown {
  try {
    return parseJson(utf8.decode(data));
  } catch {
    throw invalid();
  }
}

/** Fails if the connection closes before the end of the body. */
async function readAll(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Reads on without storing. Leaving the loop would close the connection
    // before the client can receive the error.
    if (size <= limit) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > limit) throw new RequestError(413, '送信する内容が大きすぎます。分けるか短くしてください');
  return Buffer.concat(chunks);
}

function invalid(): RequestError {
  return new RequestError(400, '入力の項目と形式を確認してください');
}
