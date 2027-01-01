import type { ProviderName } from '@sacty/contracts/config';
import type { Credential, Request } from '@sacty/contracts/job';
import type { RunResult } from '@sacty/system/process';

import { isRecord } from '../sources/query.js';
import { officialModel } from '../usage.js';
import { readRun } from './stream.js';
import { parseObject } from './turn.js';

type Mode = Credential['mode'] | undefined;

const readers: Readonly<Record<ProviderName, (stdout: Buffer, model: string, mode: Mode) => boolean>> = {
  claude: claudeReplaced,
  codex: codexReplaced,
};

/**
 * Whether the CLI itself says that another model has done the work. A CLI that
 * names no model says nothing about it, so that is not a mismatch.
 */
export function usedOtherModel({ agent, credential }: Request, out: RunResult): boolean {
  if (agent.provider === '' || agent.model === undefined) return false;
  return readers[agent.provider](out.stdout, agent.model, credential?.mode);
}

/**
 * Claude Code can use an auxiliary model beside the requested one, so only the
 * absence of the requested one counts. An alias and the names of another service
 * cannot be compared.
 */
function claudeReplaced(stdout: Buffer, model: string, mode: Mode): boolean {
  const named = readRun(stdout, mode).envelope?.modelUsage;
  if (!model.startsWith('claude-') || !isRecord(named)) return false;
  const used = Object.entries(named);
  const isOther = ([name, usage]: [string, unknown]): boolean => {
    const official = officialModel(usage);
    return official !== undefined && official !== model && name !== model;
  };
  return used.length > 0 && used.every(isOther);
}

/** Codex names no model in its usage. It only reports that the provider has replaced the requested one. */
function codexReplaced(stdout: Buffer, model: string): boolean {
  return readEvents(stdout.toString()).some((event) => {
    const notice = readNotice(event);
    return notice !== undefined && notice.to !== model;
  });
}

/** Undefined stands for a line that cannot be read. */
type CodexEvent = Record<string, unknown> | undefined;

function readEvents(stdout: string): CodexEvent[] {
  const lines = stdout.split('\n').filter((line) => line.trim() !== '');
  return lines.map((line) => parseObject(line));
}

const rerouted = /^model rerouted: (\S+) -> (\S+) \(\w+\)$/;

function readNotice(event: CodexEvent): { from: string; to: string } | undefined {
  const item = event?.item;
  // The model writes items of other types, and those can quote anything.
  if (!isRecord(item) || item.type !== 'error' || typeof item.message !== 'string') return undefined;
  const match = rerouted.exec(item.message);
  return match === null ? undefined : { from: match[1], to: match[2] };
}

/** Steps that make no request. */
const silentSteps: ReadonlySet<string> = new Set(['thread.started', 'turn.started']);
/**
 * After the notice, reasoning is a part of the single reply. Before it, a model
 * has already worked, and that can have been the requested one.
 */
const replacedFromTheStart =
  /^notice (?:reasoning )*(?:agent_message (?:reasoning )*)?turn\.(?:completed|failed)$/;

/**
 * The models that can have used what Codex counts, as far as its notices tell.
 * Empty without a notice about another model, because silence names none.
 *
 * The counts are one sum for the whole run, and a notice does not tell for how
 * many requests it holds. So the new model has only used all of it if no other
 * step came before the notice and a single reply followed. Otherwise every model
 * is returned. A warning is a step too, because a request can be behind it.
 */
export function codexModels(stdout: string, requested: string | undefined): string[] {
  const events = readEvents(stdout);
  const notices = events.map(readNotice).filter((notice) => notice !== undefined);
  if (notices.every(({ to }) => to === requested)) return [];
  const steps = events.map(stepName).filter((step) => !silentSteps.has(step));
  if (replacedFromTheStart.test(steps.join(' '))) return notices.map(({ to }) => to);
  return [...new Set(notices.flatMap(({ from, to }) => [from, to]))];
}

function stepName(event: CodexEvent): string {
  if (event === undefined) return 'unreadable';
  if (readNotice(event) !== undefined) return 'notice';
  return String(isRecord(event.item) ? event.item.type : event.type);
}
