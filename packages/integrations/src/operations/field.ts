import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { digest } from '@sacty/contracts/digest';
import { outbound } from '@sacty/system/outbound';
import { parseJson } from '@sacty/contracts/json';
import type { OperationFailure, Reading, Registration } from '@sacty/contracts/operations';
import {
  allowedValue,
  fieldDestination,
  isHash,
  isLine,
  isName,
  readableValue,
} from '@sacty/domain/operations';
import { exact, text, oneOf } from '@sacty/domain/job/shape';
import { lookup, isObject } from '@sacty/domain/policy/shape';
import { failures, maxMessage, operations } from './contract.js';

export interface FieldCommand {
  action: 'inspect' | 'replace';
  connection: string;
  destination: string;
  intent: string;
  base?: string;
  value?: string;
}
type Failure = { operation: string; outcome: OperationFailure };
type Success = { operation: string; outcome: 'applied' | 'current' | 'matched' } & Reading;
export type FieldAnswer = Failure | Success;
const tag = (value: unknown): value is string => text(value) && /^"[!#-~]{1,200}"$/.test(value);
const command = exact<FieldCommand>(
  { action: oneOf('inspect', 'replace'), connection: isName, destination: isHash, intent: isHash },
  { base: tag, value: isLine },
);
export function isFieldCommand(input: unknown): input is FieldCommand {
  return (
    command(input) &&
    (input.action === 'inspect'
      ? input.base === undefined && input.value === undefined
      : !!input.base && !!input.value)
  );
}
const failure = exact<Failure>({ operation: isHash, outcome: oneOf(...failures) }, {});
const success = exact<Success>(
  { operation: isHash, outcome: oneOf('current', 'applied', 'matched'), version: tag, value: readableValue },
  {},
);
export function isFieldAnswer(input: unknown, cmd: FieldCommand, reconcile: boolean): input is FieldAnswer {
  if (failure(input)) return input.operation === digest(cmd) && (reconcile || input.outcome !== 'not_applied');
  if (!success(input) || input.operation !== digest(cmd)) return false;
  if (cmd.action === 'inspect') return input.outcome === 'current';
  return input.outcome !== 'current' && input.value === cmd.value && input.version !== cmd.base;
}
export function describeField(connection: string, registration: Registration) {
  return {
    protocol: 1,
    connection,
    service: 'json-field',
    destination: fieldDestination(registration.resource, registration.field ?? ''),
    operations,
  };
}

type Resource = { status: number; current?: Reading; last?: string };
const maxWait = 12_000;
function exchange(url: string, field: string, token: string, change?: FieldCommand) {
  const payload = change ? JSON.stringify({ [field]: change.value }) : undefined;
  const send = url.startsWith('https://') ? https : http;
  return new Promise<Resource>((resolve, reject) => {
    const req = send(
      url,
      {
        agent: false,
        method: change ? 'PATCH' : 'GET',
        signal: AbortSignal.timeout(maxWait),
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          ...(payload &&
            change && {
              'Content-Type': 'application/merge-patch+json',
              'Content-Length': Buffer.byteLength(payload),
              'Idempotency-Key': change.intent,
              'If-Match': change.base,
            }),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (change || status !== 200) {
          res.destroy();
          resolve({ status });
          return;
        }
        void (async () => {
          if (
            res.headers['content-encoding'] ||
            !/^application\/json(?:\s*;|$)/i.test(res.headers['content-type'] ?? '')
          )
            throw new Error();
          const parts: Buffer[] = [];
          let size = 0;
          for await (const part of res) {
            size += part.length;
            if (size > maxMessage) throw new Error();
            parts.push(part);
          }
          const body = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
          const value = isObject(body) ? lookup(body, field) : undefined;
          const version = res.headers.etag;
          const last = res.headers['sacty-last-operation'];
          if (!readableValue(value) || !tag(version) || value.includes(token) || version.includes(token))
            throw new Error();
          resolve({ status, current: { value, version }, ...(isHash(last) && { last }) });
        })().catch((err) => {
          res.destroy();
          reject(err);
        });
      },
    );
    req.once('error', reject);
    req.end(payload);
  });
}

/** A single conditional JSON Merge Patch. No redirect, generic HTTP relay or retry. */
export function jsonField(connection: string, registration: Registration, token: string, until: number) {
  const info = describeField(connection, registration);
  const { resource, field } = registration;
  if (!field || !token || /[\r\n\0]/.test(token)) throw new Error('認証情報を確認してください');
  const readCurrent = () =>
    outbound('json-field', resource, () => exchange(resource, field, token), {
      signal: AbortSignal.timeout(maxWait),
    });
  let writing = false;
  return {
    describe: () => info,
    async invoke(cmd: FieldCommand, reconcile: boolean): Promise<FieldAnswer> {
      const operation = digest(cmd);
      const fail = (outcome: OperationFailure): Failure => ({ operation, outcome });
      if (
        !isFieldCommand(cmd) ||
        cmd.connection !== connection ||
        cmd.destination !== info.destination ||
        (reconcile && cmd.action !== 'replace') ||
        (cmd.action === 'replace' && !allowedValue(registration, cmd.value))
      )
        return fail('mismatch');
      if (writing) return fail('unknown');
      let read: Resource;
      try {
        read = await readCurrent();
      } catch {
        return fail(reconcile ? 'unknown' : 'not_sent');
      }
      if (!read.current)
        return fail(read.status === 401 || read.status === 403 ? 'denied' : reconcile ? 'unknown' : 'not_sent');
      if (cmd.action === 'inspect') return { operation, outcome: 'current', ...read.current };
      if (reconcile) {
        if (read.current.version === cmd.base) return fail('not_applied');
        if (read.current.value !== cmd.value) return fail('unknown');
        return { operation, outcome: read.last === cmd.intent ? 'applied' : 'matched', ...read.current };
      }
      if (read.current.version !== cmd.base) {
        if (read.last === cmd.intent && read.current.value === cmd.value)
          return { operation, outcome: 'applied', ...read.current };
        return fail('conflict');
      }
      if (Date.now() >= until || writing) return fail('not_sent');
      writing = true;
      let dispatched = false;
      try {
        const sent = await outbound(
          'json-field',
          resource,
          async () => {
            // A queued change may outlive its authorization. Never send it late.
            if (Date.now() >= until) return;
            dispatched = true;
            return exchange(resource, field, token, cmd);
          },
          { signal: AbortSignal.timeout(Math.max(0, Math.min(maxWait, until - Date.now()))) },
        );
        if (!sent) return fail('not_sent');
        const { status } = sent;
        if (status === 412 || status === 409) {
          const { current, last } = await readCurrent();
          if (!current || current.version === cmd.base) return fail('unknown');
          if (last === cmd.intent && current.value === cmd.value)
            return { operation, outcome: 'applied', ...current };
          return fail('conflict');
        }
        if (status === 401 || status === 403) return fail('denied');
        if ([400, 404, 405, 413, 415, 422, 429].includes(status)) return fail('rejected');
        if (![200, 204].includes(status)) return fail('unknown');
        const { current } = await readCurrent();
        if (!current || current.value !== cmd.value || current.version === cmd.base) return fail('unknown');
        return { operation, outcome: 'applied', ...current };
      } catch {
        return fail(dispatched ? 'unknown' : 'not_sent');
      } finally {
        writing = false;
      }
    },
  };
}
