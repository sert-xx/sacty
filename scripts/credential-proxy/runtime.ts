/** These inputs belong to the task and the operator. None comes from tool arguments or a remote page. */
import { digest } from '@sacty/contracts/digest';
import type { Page } from '@sacty/contracts/policy';
import {
  checkedDocument,
  describe,
  failure,
  isAnswer,
  matches,
  maxMessage,
  registered,
  revision,
  type Address,
  type Answer,
  type Baseline,
  type Command,
  type Endpoint,
} from './contract.js';
import { loopback, type Channel } from './http.js';
import type { Journal } from './journal.js';

export type Access = { mode: 'external' | 'standard'; port: number } | { mode: 'disabled'; direct?: Endpoint };
export interface Assignment extends Baseline {
  task: string;
  request: string;
  address: Address;
  stage: 'external' | 'consult' | 'review' | 'verify';
  /** Explicit scope of the originating request, supplied independently of the agent. */
  instruction: {
    from: 'human' | 'schedule' | 'material';
    action: 'replace' | 'read' | 'draft' | 'unclear';
    connection?: string;
    page?: string;
    change?: string;
    link?: string;
  };
}

type Result = Answer & { confirmed_before?: true };
export type Operation = 'inspect' | 'replace' | 'reconcile' | 'retry';
export function mayChange({ stage, instruction: i, address: a }: Assignment) {
  return (
    stage === 'external' &&
    i.from === 'human' &&
    i.action === 'replace' &&
    i.connection === a.connection &&
    i.page === a.page &&
    !!i.change?.trim()
  );
}

function confirmsLink(a: Address, link: string | undefined): boolean {
  if (link === undefined) return true;
  try {
    const url = new URL(link);
    if (url.origin !== a.site || url.username || url.password) return false;
    if (url.pathname === '/wiki/pages/viewpage.action') {
      const ids = url.searchParams.getAll('pageId');
      return ids.length === 1 && ids[0] === a.page;
    }
    return (
      /^\/wiki\/spaces\/[^/]+\/pages\/([1-9][0-9]*)(?:\/[^/]*)?$/.exec(url.pathname)?.[1] === a.page &&
      [...url.searchParams.keys()].every((key) => key === 'atlOrigin')
    );
  } catch {
    return false;
  }
}

function channel(connection: string, access?: Access): Channel | undefined {
  if (!registered(connection)) return;
  switch (access?.mode) {
    case 'disabled':
      return access.direct;
    case 'external':
    case 'standard':
      return loopback(connection, access.port);
    default:
      return;
  }
}

/** Each explicit request has one durable operation, also after a model or process restart. */
export function session(input: Assignment, access: Access | undefined, log: Journal) {
  const task = structuredClone(input);
  const { address, instruction, previous } = task;
  const { connection, destination } = describe(address);
  const intent = digest([task.task, task.request]);
  const base = revision(previous);
  const common = { connection, destination, base, intent };
  const route = access?.mode;
  const client = channel(connection, access);
  const allowed = mayChange(task);
  const consistent =
    registered(connection) &&
    !!task.task &&
    !!task.request &&
    (!instruction.connection || instruction.connection === connection) &&
    (!instruction.page || instruction.page === address.page) &&
    previous.id === address.page &&
    previous.url === address.site + '/wiki/pages/viewpage.action?pageId=' + address.page &&
    checkedDocument(task.original) &&
    task.original.title === address.title &&
    digest(task.original) === previous.text_hash &&
    confirmsLink(address, instruction.link);

  async function run(operation: Operation, document?: Page): Promise<Result> {
    const read: Command = { ...common, action: 'inspect' };
    if (!client || !route) return failure(read, 'not_sent');
    if (!consistent) return failure(read, 'mismatch');
    if (operation !== 'inspect' && !allowed) return failure(read, 'rejected');
    if (operation === 'replace' && (!checkedDocument(document) || document.title !== address.title))
      return failure(read, 'rejected');
    // Never accept a different document, even under an identical intent after a provider switch.
    const prior = operation === 'inspect' ? undefined : log.read(intent, route);
    const command: Command =
      operation === 'inspect'
        ? read
        : operation === 'replace'
          ? { ...common, action: 'replace', document: structuredClone(document) }
          : (prior?.command ?? read);
    if (
      (operation !== 'inspect' && command.action !== 'replace') ||
      command.base !== base ||
      command.destination !== destination ||
      command.connection !== connection ||
      (prior && digest(command) !== digest(prior.command))
    )
      return failure(command, 'mismatch');
    if (Buffer.byteLength(JSON.stringify(command)) > maxMessage) return failure(command, 'rejected');
    const retry = operation === 'retry' && prior?.outcome !== 'applied';
    if (
      retry &&
      prior &&
      (prior.outcome === 'denied' || prior.outcome === 'rejected' || prior.outcome === 'conflict')
    )
      return failure(command, prior.outcome);
    if (retry && (!prior || !['not_applied', 'not_sent'].includes(prior.outcome) || prior.until > Date.now()))
      return failure(command, 'unknown');

    const uncertain = (): Result => ({
      ...failure(command, 'unknown'),
      ...(prior?.outcome === 'applied' && { confirmed_before: true }),
    });
    const lookup = !!prior && !retry;
    try {
      if (!matches(await client.describe(), describe(address))) return failure(command, 'mismatch');
    } catch {
      return prior ? uncertain() : failure(command, 'not_sent');
    }
    if (!lookup && command.action === 'replace' && !log.claim(command, route, Date.now(), prior))
      return failure(command, 'unknown');
    const attempt = (prior?.attempt ?? 0) + (lookup ? 0 : 1);
    let result: Answer;
    try {
      const reply = await client.invoke(command, lookup);
      if (!isAnswer(reply, command, previous, lookup, address)) throw new Error();
      result = reply;
    } catch {
      result = failure(command, command.action === 'replace' ? 'unknown' : 'not_sent');
    }
    if (command.action === 'inspect') return result;
    if (lookup) {
      // Only successful reconciliation or proof of an unchanged page is conclusive.
      if (
        result.outcome !== 'applied' &&
        (result.outcome !== 'not_applied' || prior.until > Date.now() || prior.outcome === 'applied')
      )
        return uncertain();
      if (prior.outcome === 'applied') return result;
    }
    // An explicit 'unknown' may mean the service is still processing a PUT.
    if (!log.record(command, attempt, result.outcome)) return failure(command, 'unknown');
    return result;
  }

  return {
    connection,
    allowed,
    original: structuredClone(task.original),
    previousVersion: previous.version,
    unavailable: client
      ? undefined
      : route === 'disabled'
        ? '実行先に直結用の接続と認証の設定がありません。'
        : '接続経路が設定されていません。',
    execute: async (op: Operation, document?: Page): Promise<Result> => {
      // Neither an exception nor an upstream error body is safe to send to a model.
      try {
        return await run(op, document);
      } catch {
        return failure({ ...common, action: 'inspect' }, 'unknown');
      }
    },
  };
}

export type Session = ReturnType<typeof session>;
