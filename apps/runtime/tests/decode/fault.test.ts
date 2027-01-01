import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import type { ProviderName } from '@sacty/contracts/config';
import type { Credential, Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import type { RunResult } from '@sacty/system/process';
import { createFile } from '@sacty/system/worktree/files';

import { decodeAgent } from '../../src/decode.js';
import { file, sample, secret } from '../prompt/requests.js';

// The forms were recorded from Claude Code 2.1.358 and Codex 0.163.0 against
// synthetic replies. Only the texts of the provider are shortened. Some of the
// failures that have to stay are variants that nobody has recorded.

type Mode = Credential['mode'];

const done = { summary: '保存しました。', dependency: '', question: '' };
const models = { claude: 'claude-sonnet-5-6', codex: 'gpt-6.1-terra' };

const expired =
  'Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.';
const reused =
  'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.';
const noQuota = 'Quota exceeded. Check your plan and billing details.';
/** What Codex offers with each personal plan, before it tells when the limit ends. */
const offers = {
  free: 'Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus),',
  plus: 'Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits',
  pro: 'Visit https://chatgpt.com/settings/usage to purchase more credits',
};
const limited = (offer: string, end = '11:27 PM'): string =>
  `You’ve hit your usage limit. ${offer} or try again at ${end}.`;
const planLimit = limited(offers.plus);

const invalidKey = {
  api_error_status: 401,
  api_error_type: 'authentication_error',
  result: 'Invalid API key · Fix external API key',
};
const claudeLimit = {
  api_error_status: 429,
  api_error_type: 'rate_limit_error',
  api_error: 'usage_limit_reached',
  result: "You've hit your 5-hour limit · resets 11:27pm (UTC)",
};
const noCredit = {
  api_error_status: 400,
  api_error_type: 'invalid_request_error',
  result: 'Credit balance is too low',
};
const opus = 'claude-opus-5-6';
const noOpus = {
  api_error_status: 400,
  api_error_type: 'invalid_request_error',
  result:
    'Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, run /logout and /login for the plan to take effect.',
};

function request(provider: ProviderName, mode: Mode = 'api-key', model = models[provider]): Request {
  const credential = { mode, value: secret };
  return { ...sample('implement', {}, provider), agent: { provider, model }, credential };
}

function output(events: readonly unknown[], code = 1): RunResult {
  const lines = events.map((event) => JSON.stringify(event));
  return { stdout: Buffer.from(lines.join('\n')), stderr: Buffer.alloc(0), code };
}

function used(name: string, extra: object = {}): object {
  return { [name]: { outputTokens: 15, canonicalModel: name, provider: 'firstParty', ...extra } };
}

/** The envelope of Claude Code after an error of the API. `before` are the events that a login prints as well. */
function refused(fields: object, ...before: object[]): RunResult {
  const ended = { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error' };
  return output([...before, { ...ended, stop_reason: 'stop_sequence', modelUsage: {}, ...fields }]);
}

const window = (status: string): object => ({ status, utilization: 0.5, resetsAt: 1798670162 });

/** The notice of Claude Code about a plan that has nothing left for five hours. */
function limits(change: object = {}): object {
  const info = { status: 'rejected', resetsAt: 1798670162, rateLimitType: 'five_hour', isUsingOverage: false };
  const windows = { five_hour: window('rejected') };
  return { type: 'rate_limit_event', rate_limit_info: { ...info, unifiedWindows: windows, ...change } };
}

const started = { type: 'system', subtype: 'init' };
/** Claude Code shows a failure as a message before it ends. */
const shown = { type: 'assistant', is_api_error_message: true, api_error: 'usage_limit_reached' };
const reading = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } };
const material = { type: 'user', message: { content: [{ type: 'tool_result', content: '本文' }] } };

/** The events of Codex, which end with the error of its turn. */
function failed(message: string, ...items: object[]): RunResult {
  const completed = items.map((item) => ({ type: 'item.completed', item }));
  const last = { type: 'turn.failed', error: { message } };
  return output([{ type: 'turn.started' }, ...completed, { type: 'error', message }, last]);
}

async function code(asked: Request, out: RunResult, pack?: Files): Promise<string | undefined> {
  const result = await decodeAgent(asked, out, '', pack);
  assert.deepEqual(Object.keys(result).sort(), ['problem', 'usage']);
  return result.problem?.code;
}

/** The failure is explained to a person, but it never moves the work to the other provider. */
async function stays(asked: Request, out: RunResult, label: string, pack?: Files): Promise<void> {
  const found = await code(asked, out, pack);
  assert.ok(['auth', 'limit', 'cli', 'process', 'output_limit'].includes(found ?? ''), `${label}: ${found}`);
}

test('a provider that cannot be used has a code of its own', async () => {
  const cases: [Request, RunResult, string][] = [
    [request('claude', 'api-key'), refused(invalidKey), 'provider_auth'],
    [request('claude', 'subscription'), refused(invalidKey), 'provider_auth'],
    [request('claude', 'api-key'), refused(noCredit), 'provider_quota'],
    [request('claude', 'subscription', opus), refused(noOpus), 'provider_model'],
    [request('codex', 'subscription'), failed(expired), 'provider_auth'],
    [request('codex', 'subscription'), failed(reused), 'provider_auth'],
  ];
  for (const [asked, out, expected] of cases) {
    assert.equal(await code(asked, out), expected, out.stdout.toString());
  }
});

test('the limit of a personal plan counts for Codex, whenever it ends', async () => {
  const asked = request('codex', 'subscription');
  for (const offer of Object.values(offers)) {
    for (const end of ['9:05 AM', '11:27 PM', 'Jan 4th, 2027 9:55 PM', 'Dec 21st, 2026 12:00 AM']) {
      const message = limited(offer, end);
      assert.equal(await code(asked, failed(message)), 'provider_quota', message);
    }
    for (const end of ['', 'later', '11:27 PM. Ask your admin', '11:27 PM.\nAsk your admin']) {
      const message = limited(offer, end);
      await stays(asked, failed(message), message);
    }
  }
});

test('the limit of a Codex key stays, because an organization can have set it', async () => {
  const command = { type: 'command_execution', command: 'npm test' };
  const runs: [RunResult, boolean][] = [
    [failed(noQuota), false],
    [failed(noQuota, { type: 'agent_message', text: '確認します。' }), false],
    [failed(noQuota, command), true],
  ];
  for (const [out, acted] of runs) {
    const { problem } = await decodeAgent(request('codex', 'api-key'), out, '');
    assert.equal(problem?.code, 'limit');
    // Only a person can decide to use the other provider, and only for a new request.
    const advice = problem?.message ?? '';
    assert.match(advice, /組織が決めた上限.*引き継ぎません.*残高.*接続先の設定.*新しく依頼/);
    assert.equal(advice.includes('外部に影響した可能性'), acted);
  }
});

test('a model that only the provider calls unsupported stays, whichever one it names', async () => {
  const refusal = (model: string): string =>
    `The '${model}' model is not supported when using Codex with a ChatGPT account.`;
  const messages = [
    JSON.stringify({ detail: refusal(models.codex) }),
    JSON.stringify({ detail: refusal('gpt-6-luna') }),
    JSON.stringify({ detail: refusal(`${models.codex}-next`) }),
    JSON.stringify({ detail: `${refusal(models.codex)} Ask your admin.` }),
    refusal(models.codex),
  ];
  for (const message of messages) {
    const { problem } = await decodeAgent(request('codex', 'subscription'), failed(message), '');
    assert.equal(problem?.code, 'cli', message);
    assert.match(problem?.message ?? '', /指定のモデルを今の契約で使えるか/, message);
  }
});

test('the limit of a plan counts for Claude Code if its notice says so', async () => {
  const asked = request('claude', 'subscription');
  const week = { five_hour: window('allowed'), seven_day: window('rejected') };
  const allowed = { status: 'allowed', unifiedWindows: { five_hour: window('allowed') } };
  const cases: Record<string, RunResult> = {
    'five hours': refused(claudeLimit, started, limits(), shown),
    'a week': refused(claudeLimit, limits({ rateLimitType: 'seven_day', unifiedWindows: week }), shown),
    'after a file was read': refused(
      { ...claudeLimit, modelUsage: used(models.claude) },
      started,
      limits(allowed),
      reading,
      material,
      limits(),
      shown,
    ),
    'without the message': refused(claudeLimit, limits()),
    // Only the fields count, so another version may use other words.
    'another sentence': refused({ ...claudeLimit, result: 'A sentence of another version' }, limits(), shown),
  };
  for (const [name, out] of Object.entries(cases)) {
    assert.equal(await code(asked, out), 'provider_quota', name);
  }
});

test('any other limit of Claude Code with a login stays', async () => {
  const asked = request('claude', 'subscription');
  const notices: Record<string, object> = {
    'a short rate limit': limits({ unifiedWindows: { five_hour: window('allowed') } }),
    'a short rate limit without any window': limits({ rateLimitType: undefined, unifiedWindows: undefined }),
    'the spend limit of an organization': limits({
      overageStatus: 'rejected',
      overageDisabledReason: 'org_level_disabled_until',
    }),
    'any other word about the use beyond the plan': limits({ overageResetsAt: 1798670162 }),
    'a use beyond the plan': limits({ isUsingOverage: true }),
    'nothing about the use beyond the plan': limits({ isUsingOverage: undefined }),
    'a warning': limits({ status: 'allowed_warning' }),
    'an unknown window': limits({
      rateLimitType: 'seven_day_opus',
      unifiedWindows: { five_hour: window('rejected'), seven_day_opus: window('rejected') },
    }),
    'another window than the one that is used up': limits({ rateLimitType: 'seven_day' }),
    'an unreadable window': limits({ unifiedWindows: { five_hour: 'rejected' } }),
    'an empty notice': { type: 'rate_limit_event' },
    'an unreadable notice': { type: 'rate_limit_event', rate_limit_info: 'rejected' },
  };
  for (const [name, notice] of Object.entries(notices)) {
    assert.equal(await code(asked, refused(claudeLimit, started, notice, shown)), 'limit', name);
    // An earlier notice does not replace the last one.
    assert.equal(await code(asked, refused(claudeLimit, limits(), notice, shown)), 'limit', `later: ${name}`);
  }

  const answered = { ...claudeLimit, modelUsage: used(models.claude) };
  const spent = refused(claudeLimit, limits(), shown);
  const lines = (...texts: string[]): Buffer => Buffer.from(texts.join('\n'));
  const notice = JSON.stringify(limits());
  const end = refused(claudeLimit).stdout.toString();
  const runs: Record<string, RunResult> = {
    'no notice': refused(claudeLimit, started, shown),
    'work after the notice': refused(answered, limits(), reading, material, shown),
    'something unknown after the notice': refused(claudeLimit, limits(), { type: 'something_new' }, shown),
    'a notice after the end': { ...spent, stdout: lines(end, notice) },
    'a notice that was cut off': { ...spent, stdout: lines(notice, notice.slice(0, 60), end) },
    'another failure after it': refused({ ...claudeLimit, api_error: undefined }, limits(), shown),
    'a busy service after it': refused(
      { api_error_status: 529, api_error_type: 'overloaded_error' },
      limits(),
      shown,
    ),
    'another model': refused({ ...claudeLimit, modelUsage: used('claude-haiku-5-5') }, limits(), shown),
    'incomplete output': { ...spent, truncated: true },
    'an end by a signal': { ...spent, code: 137 },
    'no failure of the command': { ...spent, code: 0 },
  };
  for (const [name, out] of Object.entries(runs)) await stays(asked, out, name);
  // Only a login has a plan.
  for (const mode of ['api-key', 'bedrock'] as const) await stays(request('claude', mode), spent, mode);
});

test('a limit of Claude Code with a login stays without a notice, because a short one reads the same', async () => {
  const sentences = [
    // Recorded for the limit of the plan and for a short one while the plan had enough left.
    claudeLimit.result,
    "You've hit your weekly limit · resets Jan 4, 2027, 9:55pm (UTC)",
    "You've hit your org's monthly spend limit · ask your admin to raise it at https://claude.ai/admin-settings/usage · your 5-hour limit resets 11:55pm (UTC)",
    'A sentence of another version',
  ];
  for (const result of sentences) {
    const out = refused({ ...claudeLimit, result });
    const { problem } = await decodeAgent(request('claude', 'subscription'), out, '');
    assert.equal(problem?.code, 'limit', result);
    // Nobody knows which of them it was, so the advice names all of them.
    assert.match(problem?.message ?? '', /利用上限.*レート制限.*組織の上限/, result);
  }
});

test('a model only counts as unsupported if the CLI says so about the requested one', async () => {
  const asked = request('claude', 'subscription', opus);
  const unnamed: Request = { ...asked, agent: { provider: 'claude' } };
  const others: [string, Request, object][] = [
    ['another model', request('claude', 'subscription'), noOpus],
    ['an alias', request('claude', 'subscription', 'opus'), noOpus],
    ['no requested model', unnamed, noOpus],
    ['a model that has answered before', asked, { ...noOpus, modelUsage: used(opus) }],
    ['another model that has answered', asked, { ...noOpus, modelUsage: used('claude-haiku-5-5') }],
    ['no list of the models', asked, { ...noOpus, modelUsage: undefined }],
    ['a refusal', asked, { ...noOpus, api_error_status: 403, api_error_type: 'permission_error' }],
    ['a disabled organization', asked, { ...noOpus, api_error: 'org_disabled_credential' }],
    ['any other invalid request', asked, { ...noOpus, result: 'API Error: 400 Invalid model name' }],
    ['a part of a text', asked, { ...noOpus, result: `API Error: 400 ${noOpus.result}` }],
  ];
  for (const [name, wanted, fields] of others) await stays(wanted, refused(fields), name);
});

test('a refusal, a busy service and an unclear reason are no outage of Claude Code', async () => {
  const cases: Record<string, object> = {
    'missing permission': {
      api_error_status: 403,
      api_error_type: 'permission_error',
      api_error: 'request_forbidden',
    },
    'disabled organization': {
      api_error_status: 400,
      api_error_type: 'invalid_request_error',
      api_error: 'org_disabled_credential',
    },
    'login that the organization forbids': { api_error_status: 403, api_error_type: 'permission_error' },
    'short rate limit': { ...claudeLimit, api_error: undefined, result: 'Request rejected (429)' },
    overloaded: { api_error_status: 529, api_error_type: 'overloaded_error' },
    'unknown model or missing access': {
      api_error_status: 404,
      api_error_type: 'not_found_error',
      result: "There's an issue with the selected model. It may not exist or you may not have access to it.",
    },
    safety: { api_error_status: null, stop_reason: 'refusal', result: 'Safeguards flagged this message' },
    // It has the same fields as an empty balance.
    'any other invalid request': { ...noCredit, result: 'API Error: 400 prompt is too long' },
    'more than the sentence': { ...noCredit, result: 'API Error: Credit balance is too low for this' },
    'status alone': { api_error_status: 401, result: 'Unauthorized' },
    'status with a reason that nobody has seen': { ...invalidKey, api_error: 'org_not_allowed' },
    'limit of the turns': { ...invalidKey, terminal_reason: 'max_turns' },
  };
  for (const mode of ['api-key', 'subscription'] as const) {
    const asked = request('claude', mode);
    for (const [name, fields] of Object.entries(cases)) await stays(asked, refused(fields), name);
  }
});

test('a refusal, a busy service and an unclear reason are no outage of Codex', async () => {
  const unexpected = (status: string, text: string): string =>
    `unexpected status ${status}: ${text}, url: https://example.invalid/v1/responses`;
  const messages = [
    // Only the text of the provider tells these two apart.
    unexpected('401 Unauthorized', 'Incorrect API key provided.'),
    unexpected('401 Unauthorized', 'You must be a member of an organization to use the API.'),
    unexpected('403 Forbidden', 'Project `sample` does not have access to model `gpt-6.1-terra`.'),
    unexpected('403 Forbidden', 'You have insufficient permissions for this operation.'),
    unexpected('404 Not Found', 'The model `gpt-6.1-terra` does not exist or you do not have access to it.'),
    '{"error":{"message":"The model does not exist.","param":"model","code":"model_not_found"}}',
    // The login may still be valid, or an organization may have withdrawn it.
    'Failed to refresh token: 503 Service Unavailable: refused',
    'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
    'exceeded retry limit, last status: 429 Too Many Requests',
    'Selected model is at capacity. Please try a different model.',
    'Invalid prompt: your prompt was flagged as potentially violating our usage policy.',
    // The same words within another text.
    `Reconnecting... 1/5 (${noQuota})`,
    `${planLimit} Ask the owner of your workspace.`,
    'You’ve hit your usage limit.',
    // An admin can have set the limit of a workspace, so no other offer counts.
    limited('To get more access now, send a request to your admin'),
    'You’ve hit your usage limit. Try again later.',
    'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.',
  ];
  for (const mode of ['api-key', 'subscription'] as const) {
    for (const message of messages) await stays(request('codex', mode), failed(message), message);
  }
});

test('a form only counts for the logins that it was confirmed with', async () => {
  for (const mode of ['bedrock', 'openai-compatible'] as const) {
    await stays(request('claude', mode), refused(invalidKey), mode);
    await stays(request('claude', mode, opus), refused(noOpus), mode);
    for (const text of [expired, reused, noQuota, planLimit]) {
      await stays(request('codex', mode), failed(text), mode);
    }
  }
  await stays(request('claude', 'api-key', opus), refused(noOpus), 'model of a plan with a key');
  await stays(request('claude', 'subscription'), refused(noCredit), 'balance of a key with a plan');
  await stays(request('codex', 'api-key'), failed(expired), 'login with a key');
  await stays(request('codex', 'api-key'), failed(planLimit), 'limit of a plan with a key');
  await stays(request('codex', 'subscription'), failed(noQuota), 'balance of a key with a login');
});

test('only the last word of a complete run counts', async () => {
  const codex = request('codex', 'subscription');
  const message = { type: 'error', message: planLimit };
  const other = { type: 'turn.failed', error: { message: 'stream disconnected' } };
  const outage = failed(planLimit);
  assert.equal(await code(codex, outage), 'provider_quota');
  const text = outage.stdout.toString();
  const cases: Record<string, RunResult> = {
    'an earlier error': output([message, other]),
    'a missing end of the turn': output([{ type: 'turn.started' }, message]),
    'a later event': { ...outage, stdout: Buffer.from(`${text}\n{"type":"turn.started"}`) },
    'a later line': { ...outage, stdout: Buffer.from(`${text}\n${planLimit}`) },
    'an answer': failed('stream disconnected', { type: 'agent_message', text: planLimit }),
    'the output of a command': failed('stream disconnected', {
      type: 'command_execution',
      aggregated_output: text,
    }),
    'the diagnosis': { ...output([other]), stderr: Buffer.from(planLimit) },
    'incomplete output': { ...outage, truncated: true },
    'an end by a signal': { ...outage, code: 137 },
  };
  for (const [name, out] of Object.entries(cases)) await stays(codex, out, name);

  const claude = request('claude');
  await stays(claude, { ...refused(invalidKey), truncated: true }, 'incomplete envelope');
  await stays(claude, { ...refused(invalidKey), code: 137 }, 'envelope before a signal');
  await stays(claude, refused({ ...invalidKey, is_error: false }), 'envelope without an error');
  // A key only gets the envelope, so with anything beside it the reason is not certain.
  for (const fields of [invalidKey, noCredit]) {
    const report = refused(fields).stdout.toString();
    for (const text of [`warning\n${report}`, `${report}\nwarning`, `${report}\n${report}`]) {
      await stays(claude, { ...refused(fields), stdout: Buffer.from(text) }, text);
    }
  }
});

test('work is not repeated elsewhere if a program may have acted outside', async () => {
  const text: Files = { 'skills/stock/SKILL.md': file('在庫の調べ方\n') };
  const helper: Files = {
    ...text,
    'skills/stock/count.sh': createFile(Buffer.from('#!/bin/sh\n'), true),
  };
  const claude = request('claude', 'subscription');
  const midway = refused({ ...invalidKey, modelUsage: used(models.claude) });
  assert.equal(await code(claude, refused(invalidKey), helper), 'provider_auth');
  const { problem } = await decodeAgent(claude, midway, '', helper);
  assert.equal(problem?.code, 'auth');
  assert.match(problem?.message ?? '', /期限が切れて.*外部に影響した可能性/);
  await stays(claude, refused({ ...invalidKey, modelUsage: undefined }), 'no list of the models', helper);
  // Without a shell, nothing else leaves the workspace.
  assert.equal(await code(claude, midway, text), 'provider_auth');
  assert.equal(await code(claude, midway), 'provider_auth');
  const spent = refused({ ...claudeLimit, modelUsage: used(models.claude) }, reading, limits(), shown);
  assert.equal(await code(claude, spent, helper), 'limit');
  assert.equal(await code(claude, spent, text), 'provider_quota');

  const codex = request('codex', 'subscription');
  const reply = { type: 'agent_message', text: '確認します。' };
  const command = { type: 'command_execution', command: 'npm test' };
  assert.equal(await code(codex, failed(planLimit, reply), helper), 'provider_quota');
  // Its shell needs no helper to reach something outside.
  for (const item of [command, { type: 'mcp_tool_call' }, { type: 'something_new' }]) {
    assert.equal(await code(codex, failed(planLimit, reply, item)), 'limit', item.type);
  }
  // It may not have ended either.
  const started = output([
    { type: 'item.started', item: command },
    { type: 'turn.failed', error: { message: planLimit } },
  ]);
  assert.equal(await code(codex, started), 'limit');
});

test('a consultation of Codex that has only searched its material goes on elsewhere', async () => {
  const asked: Request = { ...request('codex', 'subscription'), stage: 'respond' };
  const lookup = {
    type: 'mcp_tool_call',
    server: 'sacty',
    tool: 'lookup',
    arguments: { operation: 'search', pattern: '在庫' },
    result: { content: [{ type: 'text', text: 'src/stock.mjs:1: 在庫' }] },
    error: null,
    status: 'completed',
  };
  const reply = { type: 'agent_message', text: '確認します。' };
  // A helper that was offered, but not started, changes nothing.
  const helper: Files = { 'skills/stock/count.sh': createFile(Buffer.from('#!/bin/sh\n'), true) };
  assert.equal(await code(asked, failed(planLimit, reply, lookup, lookup), helper), 'provider_quota');
  const open = output([
    { type: 'item.started', item: { ...lookup, result: null, status: 'in_progress' } },
    { type: 'turn.failed', error: { message: planLimit } },
  ]);
  assert.equal(await code(asked, open), 'provider_quota');

  const others: [string, object][] = [
    ['the helper of a skill', { ...lookup, server: 'sacty_helper', tool: 'run' }],
    ['the same name on another server', { ...lookup, server: 'other' }],
    ['another tool of the server', { ...lookup, tool: 'run' }],
    ['a joined name', { ...lookup, server: undefined, tool: 'mcp__sacty__lookup' }],
    ['a joined name on the server', { ...lookup, tool: 'sacty__lookup' }],
    ['a longer name', { ...lookup, tool: 'lookup_and_send' }],
    ['another spelling', { ...lookup, server: 'Sacty' }],
    ['no name', { type: 'mcp_tool_call' }],
    ['a command', { ...lookup, type: 'command_execution', command: 'sacty-runtime sources' }],
    ['a search on the web', { ...lookup, type: 'web_search' }],
    ['something new', { ...lookup, type: 'something_new' }],
  ];
  for (const [name, item] of others) {
    const { problem } = await decodeAgent(asked, failed(planLimit, lookup, item), '');
    assert.equal(problem?.code, 'limit', name);
    assert.match(problem?.message ?? '', /外部に影響した可能性/, name);
  }
  // Their workspace holds files of the project, so the names prove nothing.
  for (const stage of ['plan', 'implement'] as const) {
    assert.equal(await code({ ...asked, stage }, failed(planLimit, lookup)), 'limit', stage);
  }
  // The search does not make an unclear reason certain.
  const busy = 'exceeded retry limit, last status: 429 Too Many Requests';
  assert.equal(await code(asked, failed(busy, lookup)), 'limit');
});

function answered(fields: object): RunResult {
  const ended = { type: 'result', subtype: 'success', is_error: false, structured_output: done };
  return output([{ ...ended, usage: { input_tokens: 8, output_tokens: 15 }, ...fields }], 0);
}

function discarded(result: Result): void {
  assert.equal(result.problem?.code, 'unexpected_model');
  assert.equal(result.summary, undefined);
  // It is paid for nevertheless.
  assert.equal(result.usage.output_tokens, 15);
}

test('the work of a model that replaced the requested one is not accepted from Claude Code', async () => {
  const other = used('claude-haiku-5-5');
  discarded(await decodeAgent(request('claude'), answered({ modelUsage: other }), ''));

  const accepted: [string, object, Request?][] = [
    ['requested model', { modelUsage: used(models.claude) }],
    ['auxiliary model beside it', { modelUsage: { ...other, ...used(models.claude) } }],
    ['nothing reported', {}],
    ['empty report', { modelUsage: {} }],
    ['unreadable report', { modelUsage: { 'claude-haiku-5-5': null } }],
    ['no canonical name', { modelUsage: used('claude-haiku-5-5', { canonicalModel: undefined }) }],
    ['dated name', { modelUsage: used('claude-sonnet-5-6-20260901', { canonicalModel: models.claude }) }],
    ['name of another service', { modelUsage: used('vendor.claude-haiku-5-5', { provider: 'bedrock' }) }],
    ['alias', { modelUsage: other }, request('claude', 'api-key', 'haiku')],
  ];
  for (const [name, fields, asked = request('claude')] of accepted) {
    const { problem, summary } = await decodeAgent(asked, answered(fields), '');
    assert.deepEqual([problem, summary], [undefined, done.summary], name);
  }
});

test('the work that Claude Code prints with a login changes neither its answer nor the model', async () => {
  const asked = request('claude', 'subscription');
  const printed = (name: string): RunResult => {
    const end = answered({ modelUsage: used(name) });
    const work = output([started, limits({ status: 'allowed' }), reading, material]);
    return { ...end, stdout: Buffer.concat([work.stdout, Buffer.from('\n'), end.stdout, Buffer.from('\n')]) };
  };
  const accepted = await decodeAgent(asked, printed(models.claude), '');
  assert.deepEqual(accepted, await decodeAgent(asked, answered({ modelUsage: used(models.claude) }), ''));
  assert.equal(accepted.summary, done.summary);
  discarded(await decodeAgent(asked, printed('claude-haiku-5-5'), ''));
});

async function answerFile(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'sacty-fault-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const last = join(directory, 'answer.json');
  await writeFile(last, JSON.stringify(done));
  return last;
}

test('the work of a model that replaced the requested one is not accepted from Codex', async (t) => {
  const last = await answerFile(t);
  const notice = 'model rerouted: gpt-6.1-terra -> gpt-6-luna (HighRiskCyberActivity)';
  const completed = { type: 'turn.completed', usage: { input_tokens: 8, output_tokens: 15 } };
  const turn = (item: object): RunResult => output([{ type: 'item.completed', item }, completed], 0);
  discarded(await decodeAgent(request('codex'), turn({ type: 'error', message: notice }), last));

  const accepted: [string, object][] = [
    ['quoted by the model', { type: 'agent_message', text: notice }],
    ['quoted by a command', { type: 'command_execution', aggregated_output: notice, message: notice }],
    ['another notice', { type: 'error', message: 'Model metadata for `gpt-6.1-terra` not found.' }],
    ['the requested model', { type: 'error', message: 'model rerouted: other -> gpt-6.1-terra (Reason)' }],
  ];
  for (const [name, item] of accepted) {
    const { problem, summary } = await decodeAgent(request('codex'), turn(item), last);
    assert.deepEqual([problem, summary], [undefined, done.summary], name);
  }
  // The provider had a reason of its own, so the failure that follows moves nothing.
  const asked = request('codex', 'subscription');
  await stays(asked, failed(planLimit, { type: 'error', message: notice }), 'failure after it');
});
