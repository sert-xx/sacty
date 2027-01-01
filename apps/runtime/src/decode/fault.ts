/**
 * Recognizes that a provider cannot be used at all. The controller may hand the
 * work to the other provider for these codes, so a doubt never leads to one.
 * `classify` explains every other failure, but only for display.
 *
 * The forms below were recorded from the versions in docker/Dockerfile. Check
 * them again with every update. Left out on purpose, because a failure that has
 * to stay can look the same:
 * - a limit of Claude Code with a login, unless its notice says that a window of
 *   the plan is used up. A short rate limit and the spend limit of an organization
 *   end with the same fields, and the short one can even have the same sentence.
 * - an unknown model, for which both CLIs say that the access may be missing, and
 *   one that only the text of the provider calls unsupported. Codex repeats that
 *   text for a login and adds no field of its own, whatever model it names.
 * - the status 401 of Codex, which only the text of the provider explains
 */
import type { ProviderName } from '@sacty/contracts/config';
import type { Credential, Request, Result } from '@sacty/contracts/job';
import { Outage } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { fail } from '@sacty/domain/job';
import { programs } from '@sacty/domain/job/programs';
import type { RunResult } from '@sacty/system/process';

import { wireName } from '../invocation/provider.js';
import { isRecord } from '../sources/query.js';
import { usedOtherModel } from './model.js';
import { readRun } from './stream.js';
import { parseObject } from './turn.js';

type Mode = Credential['mode'];
type Fault = Exclude<Outage, typeof Outage.missing>;

const messages: Readonly<Record<Fault, string>> = {
  provider_auth: '提供元への認証が無効か、期限が切れています。ログインまたは API キーを更新してください。',
  provider_model:
    '指定のモデルは、今のログインでは使えません。契約を確認し、契約を変えた後ならログインを更新してください。',
  provider_quota:
    '提供元の利用上限に達したか、残高が不足しています。上限の解除を待つか、残高を確認してください。',
};

/** The codes that never move the work to the other provider. */
const heldCodes: Readonly<Record<Fault, string>> = {
  provider_auth: 'auth',
  provider_model: 'cli',
  provider_quota: 'limit',
};
const heldReason =
  '途中で動いたコマンドか補助が、外部に影響した可能性があります。確認してから、この工程を再開してください。';

interface ClaudeForm {
  fault: Fault;
  modes: readonly Mode[];
  /**
   * How the name of the requested model has to begin, if the failure is about the
   * model. No model may have answered before, or the failure is about another one.
   */
  family?: string;
  /** The notice before the failure also has to say that a window of the plan is used up. */
  spent?: true;
  /** The exact fields of the envelope. An undefined one has to be absent. */
  fields: Readonly<Record<string, unknown>>;
}

const claudeForms: readonly ClaudeForm[] = [
  {
    fault: Outage.auth,
    modes: ['api-key', 'subscription'],
    fields: { api_error_status: 401, api_error_type: 'authentication_error', api_error: undefined },
  },
  {
    fault: Outage.quota,
    modes: ['subscription'],
    spent: true,
    fields: { api_error_status: 429, api_error_type: 'rate_limit_error', api_error: 'usage_limit_reached' },
  },
  // Every invalid request has the fields of the next two, so the sentence of the CLI has to match as well.
  {
    fault: Outage.quota,
    modes: ['api-key'],
    fields: {
      api_error_status: 400,
      api_error_type: 'invalid_request_error',
      api_error: undefined,
      result: 'Credit balance is too low',
    },
  },
  {
    fault: Outage.model,
    modes: ['subscription'],
    family: 'claude-opus-',
    fields: {
      api_error_status: 400,
      api_error_type: 'invalid_request_error',
      api_error: undefined,
      result:
        'Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, run /logout and /login for the plan to take effect.',
    },
  },
];

interface CodexForm {
  fault: Fault;
  mode: Mode;
  /** Codex reports no fields, so these are whole messages of the CLI and never one of the provider. */
  messages: readonly string[];
  /** What a person reads if the work has to stay, because the message leaves open who has set the limit. */
  held?: string;
}

/** When a limit ends. The CLI adds the date if it is another day. Neither tells why it was reached. */
const limitEnd =
  /(?<= or try again at )(?:[A-Z][a-z]{2} \d{1,2}(?:st|nd|rd|th), \d{4} )?\d{1,2}:\d{2} [AP]M(?=\.$)/;

const codexForms: readonly CodexForm[] = [
  {
    // Only a new login helps. One that was withdrawn is left out, because an organization can have done it.
    fault: Outage.auth,
    mode: 'subscription',
    messages: [
      'Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.',
      'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.',
    ],
  },
  {
    // Nobody has shown that a limit set by an organization reads differently, so this one is never passed by.
    fault: Outage.quota,
    mode: 'api-key',
    messages: ['Quota exceeded. Check your plan and billing details.'],
    held: 'Codex の API キーが利用上限に達したか、残高が不足しています。組織が決めた上限の可能性があるため、別の AI には自動で引き継ぎません。残高と組織の上限を確認してから再開してください。別の AI に送ってよい場合は、運用者が接続先の設定を見直し、新しく依頼してください。',
  },
  {
    // Only what the CLI offers to a personal plan, because the admin of a workspace can have set its limit.
    fault: Outage.quota,
    mode: 'subscription',
    messages: [
      'You\u2019ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at <end>.',
      'You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at <end>.',
      'You\u2019ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at <end>.',
    ],
  },
];

interface Asked {
  mode: Mode;
  model: string | undefined;
  /** The stage has neither a shell nor a file of the project that could set up a tool. */
  consulting: boolean;
}

interface Ending {
  fault: Fault;
  /** A program may have run, and nobody can tell afterwards what it has done outside. */
  acted: boolean;
  held?: string;
}

type Reader = (stdout: Buffer, asked: Asked, pack: Files) => Ending | undefined;

const readers: Readonly<Record<ProviderName, Reader>> = { claude: claudeEnding, codex: codexEnding };

/**
 * Explains a run that has ended by itself, or returns nothing if its reason is
 * not certain. `pack` holds the files of the packed skills.
 */
export function providerFault(request: Request, out: RunResult, pack: Files = {}): Result | undefined {
  const { agent, credential, stage } = request;
  if (agent.provider === '' || credential === undefined) return undefined;
  if (out.code !== 1 || out.truncated === true) return undefined;
  // The provider had a reason of its own to replace the model, such as safety.
  if (usedOtherModel(request, out)) return undefined;
  const asked = { mode: credential.mode, model: agent.model, consulting: stage === 'respond' };
  const ending = readers[agent.provider](out.stdout, asked, pack);
  if (ending === undefined) return undefined;
  const { acted, fault, held } = ending;
  const message = (held ?? messages[fault]) + (acted ? heldReason : '');
  return fail(acted || held !== undefined ? heldCodes[fault] : fault, message);
}

function claudeEnding(stdout: Buffer, { mode, model }: Asked, pack: Files): Ending | undefined {
  const { envelope, notice } = readRun(stdout, mode);
  if (envelope?.is_error !== true || envelope.terminal_reason !== 'api_error') return undefined;
  const { modelUsage } = envelope;
  const unanswered = isRecord(modelUsage) && Object.keys(modelUsage).length === 0;
  const matches = ({ family, fields, modes, spent }: ClaudeForm): boolean =>
    modes.includes(mode) &&
    (family === undefined || (unanswered && model?.startsWith(family) === true)) &&
    (spent === undefined || usedUp(notice)) &&
    Object.entries(fields).every(([name, value]) => envelope[name] === value);
  const fault = claudeForms.find(matches)?.fault;
  // It has no shell, so it only starts a program through the helper tool. That
  // takes a reply of the model. The records of the helpers are no proof, because
  // one that was stopped has none.
  return fault && { fault, acted: programs(pack).length > 0 && !unanswered };
}

/** The windows of a plan, by their names in a notice. Any other can be a limit that somebody has set. */
const planWindows: ReadonlySet<unknown> = new Set(['five_hour', 'seven_day']);

/**
 * Whether the plan itself has nothing left. The status of the notice is not
 * enough, because a short rate limit has the same one while its window is still
 * allowed. Any word about the use beyond the plan leaves open who has limited it.
 */
function usedUp(notice: Record<string, unknown> | undefined): boolean {
  const info = notice?.rate_limit_info;
  if (!isRecord(info) || info.status !== 'rejected' || info.isUsingOverage !== false) return false;
  if (Object.keys(info).some((name) => name.startsWith('overage'))) return false;
  const { rateLimitType: name, unifiedWindows: windows } = info;
  if (typeof name !== 'string' || !planWindows.has(name) || !isRecord(windows)) return false;
  const window = windows[name];
  return isRecord(window) && window.status === 'rejected';
}

function codexEnding(stdout: Buffer, { consulting, mode }: Asked): Ending | undefined {
  const lines = stdout
    .toString()
    .split('\n')
    .filter((line) => line.trim() !== '');
  const events = lines.map((line) => parseObject(line));
  // An earlier error can belong to a connection that recovered.
  const last = events.at(-1);
  const error = last?.type === 'turn.failed' ? last.error : undefined;
  const message = isRecord(error) ? error.message : undefined;
  if (typeof message !== 'string') return undefined;
  const text = message.replace(limitEnd, '<end>');
  const form = codexForms.find((item) => item.mode === mode && item.messages.includes(text));
  if (form === undefined) return undefined;
  // Its shell can reach the network and start any file, also one of a skill.
  const acted = !events.every((event) => isHarmless(event, consulting));
  return { fault: form.fault, acted, held: form.held };
}

const spoken: ReadonlySet<unknown> = new Set(['agent_message', 'error', 'reasoning']);

/** Any other item can be a command or a tool, and so can a line that cannot be read. */
function isHarmless(event: Record<string, unknown> | undefined, consulting: boolean): boolean {
  if (event === undefined) return false;
  const { item } = event;
  if (item === undefined) return true;
  return isRecord(item) && (spoken.has(item.type) || (consulting && isOwnLookup(item)));
}

/**
 * The lookup of the runtime only reads a frozen copy. The names prove that it is
 * this one in a consultation, where nobody else sets up a server. Elsewhere, a
 * file of the project might do so.
 */
function isOwnLookup({ server, tool, type }: Record<string, unknown>): boolean {
  return type === 'mcp_tool_call' && server === wireName && tool === 'lookup';
}
