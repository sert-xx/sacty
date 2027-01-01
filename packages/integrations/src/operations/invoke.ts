import { setTimeout as delay } from 'node:timers/promises';
import { NotDispatched } from '@sacty/contracts/operations';
import { destination } from '@sacty/config/load';
import { digest } from '@sacty/contracts/digest';
import type { Operate, OperationLauncher, OperationResult, ToolInput } from '@sacty/contracts/operations';
import { allowedValue, isInvocation } from '@sacty/domain/operations';
import { address, confluence, type Registration } from './confluence.js';
import { describe, isAnswer, isCommand, maxMessage, revision, type Command } from './contract.js';
import { describeField, isFieldAnswer, isFieldCommand, jsonField, type FieldCommand } from './field.js';
import { listen, listenFor, loopback } from './http.js';
import { createPages } from '../pages.js';

const port = 14673;
function plan({ registration: r, call, target }: ToolInput) {
  if (!isInvocation(call) || r.route !== call.route) throw new Error('接続方法が一致しません');
  const { connection, key: intent, action, value, before } = call;
  if (action === 'inspect' ? value !== undefined || before !== undefined : !before || !allowedValue(r, value))
    throw new Error('変更前後の値を確認してください');
  const write = action !== 'inspect';
  const reconcile = action === 'reconcile';
  if (r.adapter === 'json-field') {
    const info = describeField(connection, r);
    const command: FieldCommand = {
      connection,
      destination: info.destination,
      intent,
      action: write ? 'replace' : 'inspect',
      ...(write && before && value && { base: before.version, value }),
    };
    if (call.page || target || !r.field || !isFieldCommand(command) || info.destination !== call.destination)
      throw new Error('登録された項目を確認してください');
    function verify(answer: unknown): OperationResult {
      if (!isFieldAnswer(answer, command, reconcile)) return { outcome: 'unknown' };
      if (!('value' in answer)) return { outcome: answer.outcome };
      return { outcome: answer.outcome, reading: { value: answer.value, version: answer.version } };
    }
    return { adapter: 'json-field', info, command, verify, reconcile } as const;
  }
  if (r.adapter !== 'confluence' || !target || !call.page || destination(target) !== call.destination)
    throw new Error('登録されたページを確認してください');
  const { original, previous } = call.page;
  if (before && (before.version !== previous.version || before.value !== original.intro))
    throw new Error('ページの版が変わりました');
  const registered: Registration = { connection, target, original, previous };
  const selected = address(registered);
  const info = describe(selected);
  const command: Command = {
    connection,
    destination: info.destination,
    base: revision(previous),
    intent,
    action: write ? 'replace' : 'inspect',
    ...(write && value && { document: { ...original, intro: value } }),
  };
  if (!isCommand(command) || Buffer.byteLength(JSON.stringify(command)) > maxMessage)
    throw new Error('ページの分量を確認してください');
  function verify(answer: unknown): OperationResult {
    if (!isAnswer(answer, command, previous, reconcile, selected)) return { outcome: 'unknown' };
    if (!('version' in answer)) return { outcome: answer.outcome };
    const { body_hash, text_hash, edition, version } = answer;
    return {
      outcome: answer.outcome,
      reading: { version, value: command.document?.intro ?? original.intro },
      receipt: { ...previous, edition, text_hash, body_hash, version },
    };
  }
  return { adapter: 'confluence', info, command, registered, verify, reconcile } as const;
}

/** Reject a mismatched destination both before dispatch and on return from a replaceable manager. */
export function operationRunner(launch: OperationLauncher): Operate {
  return async (location, call, signal) => {
    let planned;
    try {
      planned = plan({
        registration: location.registration,
        call,
        ...(location.page && { target: location.page }),
      });
    } catch {
      return { outcome: call.action === 'reconcile' ? 'unknown' : 'mismatch' };
    }
    try {
      const result = planned.verify(await launch(location, call, signal));
      if (call.action !== 'reconcile' || result.outcome === 'applied' || result.outcome === 'matched')
        return result;
      if (result.outcome === 'not_applied' && Date.now() >= call.until + 30000) return result;
      return { outcome: 'unknown' };
    } catch (error) {
      return {
        outcome:
          call.action === 'inspect' || (call.action === 'replace' && error instanceof NotDispatched)
            ? 'not_sent'
            : 'unknown',
      };
    }
  };
}

export function validCall(input: ToolInput) {
  try {
    plan(input);
    return true;
  } catch {
    return false;
  }
}

function pagesWith(token: string, until: number, readOnly: boolean) {
  const signal = readOnly ? undefined : AbortSignal.timeout(Math.max(0, Math.min(120000, until - Date.now())));
  const pages = createPages(async () => token);
  return {
    ...pages,
    apply: (...args: Parameters<typeof pages.apply>) => pages.apply(args[0], args[1], signal),
  };
}

/** The binding is supplied by the operator. A proxy accepts only this one command in its lifetime. */
export async function serveTool(input: ToolInput, token: string, at = port) {
  const p = plan(input);
  if (input.registration.route !== 'standard') throw new Error('標準の接続ではありません');
  const permit = (command: unknown, reconcile: boolean) =>
    reconcile === p.reconcile &&
    digest(command) === digest(p.command) &&
    (input.call.action !== 'replace' || Date.now() < input.call.until);
  if (p.adapter === 'confluence') {
    const endpoint = confluence(
      p.registered,
      pagesWith(token, input.call.until, input.call.action !== 'replace'),
    );
    return listen(
      {
        describe: endpoint.describe,
        invoke: async (cmd, check) => {
          if (!permit(cmd, check)) throw new Error();
          return endpoint.invoke(cmd, check);
        },
      },
      at,
    );
  }
  const endpoint = jsonField(input.call.connection, input.registration, token, input.call.until);
  return listenFor(
    {
      describe: endpoint.describe,
      invoke: async (cmd: FieldCommand, check) => {
        if (!permit(cmd, check)) throw new Error();
        return endpoint.invoke(cmd, check);
      },
    },
    isFieldCommand,
    at,
  );
}

/** Single agent tool for all three routes. It never follows an alternative route on failure. */
export async function useTool(input: ToolInput, directToken?: string, at = port) {
  const { registration: r, call } = input;
  const p = plan(input);
  const fail = (outcome: 'denied' | 'not_sent' | 'unknown' | 'mismatch') => ({
    operation: digest(p.command),
    outcome,
  });
  if (r.route === 'disabled') {
    if (!directToken && !input.target?.mock_url) return fail('denied');
    if (call.action === 'replace' && Date.now() >= call.until) return fail('not_sent');
    return p.adapter === 'confluence'
      ? confluence(p.registered, pagesWith(directToken ?? '', call.until, call.action !== 'replace')).invoke(
          p.command,
          p.reconcile,
        )
      : jsonField(call.connection, r, directToken ?? '', call.until).invoke(p.command, p.reconcile);
  }
  const channel = loopback<Command | FieldCommand>(call.connection, at);
  let description: unknown;
  const readyBy = Date.now() + (r.route === 'external' ? 10000 : 0);
  for (;;) {
    try {
      description = await channel.describe();
      break;
    } catch {
      if (Date.now() >= readyBy) return fail('not_sent');
      await delay(200);
    }
  }
  if (digest(description) !== digest(p.info)) return fail('mismatch');
  if (call.action === 'replace' && Date.now() >= call.until) return fail('not_sent');
  try {
    const result = await channel.invoke(p.command, p.reconcile);
    return p.verify(result).outcome === 'unknown' ? fail('unknown') : result;
  } catch {
    return fail('unknown');
  }
}
