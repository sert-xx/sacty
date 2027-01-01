import { requester } from '../support.js';
import { choices, staffing } from '../../src/decisions/staffing.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import type { Config, ProviderName } from '@sacty/contracts/config';
import type { Problem, Request, Usage } from '@sacty/contracts/job';
import type { Pricing } from '@sacty/contracts/pricing';
import type { Assignment, Pinned, PinnedProject } from '@sacty/contracts/task';
import { costSummary } from '@sacty/domain/pricing';

import { stock } from '../decisions/support.js';
import { file } from '../engine/author-support.js';
import { createHandover, edit, only, pass } from './support.js';

const codexModel = 'gpt-6.1-terra';
const claudeModel = 'claude-sonnet-5-6';
const assignments: Record<ProviderName, Assignment> = {
  codex: { agent: { provider: 'codex', model: codexModel }, auth: { mode: 'subscription' } },
  claude: {
    agent: { provider: 'claude', model: claudeModel },
    auth: { mode: 'api-key', secret: 'env:MODEL_KEY' },
  },
};
const quota: Problem = { code: 'provider_quota', message: '利用上限に達しました。' };
const expired: Problem = { code: 'provider_auth', message: '認証の期限が切れています。' };
const observation = { summary: '確認しました', signals: [] };
const unstarted: Usage = { input_tokens: 0, output_tokens: 0, details: { status: 'unstarted' } };
/** One million tokens, which cost exactly the rate of their model. */
const million: Usage = {
  input_tokens: 1_000_000,
  output_tokens: 0,
  details: {
    status: 'reported',
    models: [
      { tokens: { input: 1_000_000, cache_read: 0, cache_write_short: 0, cache_write_long: 0, output: 0 } },
    ],
  },
};

function pricing(codex: number, claude: number): Pricing {
  const rates = { cache_read: 0, cache_write_short: 0, cache_write_long: 0, output: 0 };
  return {
    edition: 'e1',
    sources: {},
    common: {
      codex: { [codexModel]: { rates: { ...rates, input: codex } } },
      claude: { [claudeModel]: { rates: { ...rates, input: claude } } },
    },
  };
}

/** Registers both providers, as a new task fixes them. Codex starts. */
function connect(config: Config, pinned: Pinned): void {
  const { codex, claude } = assignments;
  const assign = (assignment: Assignment): Pinned['roles'] => ({
    respond: assignment,
    plan: assignment,
    implement: assignment,
    observe: assignment,
    decide: assignment,
  });
  pinned.roles = assign(codex);
  pinned.alternates = assign(claude);
  config.providers = { codex: { auth: codex.auth }, claude: { auth: claude.auth } };
  config.agents = { lead: codex.agent };
  config.alternates = { lead: claude.agent };
  config.pricing = pricing(2, 3);
}

function connectCodex(config: Config, pinned: Pinned): void {
  connect(config, pinned);
  delete pinned.alternates;
  delete config.alternates;
  config.providers = { codex: { auth: assignments.codex.auth } };
}

function providersOf(requests: readonly Request[]): string[] {
  return requests.map(({ agent }) => agent.provider);
}

/** Takes an edit through its checks and observers to the decision. Every attempt uses the same amount. */
async function present(
  { reply, verify }: ReturnType<typeof createHandover>,
  author: Request,
  text: string,
): Promise<Request> {
  const outcome = edit({ 'src/stock.ts': file(text) });
  const observers = await verify(only(await reply(author, outcome, million), 'verify'));
  const { provider } = author.agent;
  assert.deepEqual(providersOf(observers), [provider, provider, provider]);
  let open = observers;
  for (const request of observers) open = await reply(request, { observation }, million);
  return only(open, 'decide');
}

test('work changes sides in both directions without losing a word, a decision or an amount', async () => {
  const handover = createHandover(stock, connect);
  const { act, config, current, reply, start } = handover;
  const first = only(await start({ attempts: [] }), 'implement');
  assert.deepEqual([first.agent, first.usage_details], [assignments.codex.agent, true]);

  // Later prices only apply to later reservations.
  config.pricing = pricing(20, 30);
  const second = only(await reply(first, { problem: quota }, million), 'implement');
  assert.deepEqual([second.agent, second.credential?.mode], [assignments.claude.agent, 'api-key']);
  assert.notEqual(second.id, first.id);
  assert.deepEqual([second.input, second.files], [first.input, first.files]);
  config.pricing = pricing(2, 3);

  // The side that has succeeded last goes on, until its login ends.
  const judge = await present(handover, second, '0\n');
  assert.equal(judge.agent.provider, 'claude');
  const successor = only(await reply(judge, { problem: expired }, unstarted), 'decide');
  assert.equal(successor.agent.provider, 'codex');
  assert.deepEqual(
    [successor.input.reports, successor.input.patch, successor.input.criteria],
    [judge.input.reports, judge.input.patch, judge.input.criteria],
  );
  await reply(successor, pass(), million);
  assert.equal((await current()).state, 'ready');

  // What a person has pointed out reaches the other side in the same words.
  const direction = '単位も表示する';
  const paths = ['src/stock.ts'];
  const author = only(await act({ kind: 'revise', note: direction, revision_paths: paths }), 'implement');
  const before = await current();
  const other = only(await reply(author, { problem: quota }, million), 'implement');
  assert.deepEqual(providersOf([author, other]), ['codex', 'claude']);
  assert.deepEqual([other.input.human_direction, other.input.allowed_paths], [direction, paths]);
  assert.deepEqual([other.input, other.files], [author.input, author.files]);
  const after = await current();
  assert.deepEqual([after.reworks, after.retries], [before.reworks, before.retries]);
  assert.deepEqual([after.acts, after.decisions], [before.acts, before.decisions]);

  await reply(await present(handover, other, '0 個\n'), pass(), million);
  await act({ kind: 'accept' });
  const task = await current();
  assert.deepEqual([task.state, task.reworks, task.verifications?.length], ['approved', 0, 2]);

  // Every attempt has one amount, whether or not its result was used. A verification has none.
  const { attempts = [] } = task;
  const failed = attempts.flatMap(({ agent, code }) => (code === undefined ? [] : [[agent.provider, code]]));
  assert.deepEqual(failed, [
    ['codex', 'provider_quota'],
    ['claude', 'provider_auth'],
    ['codex', 'provider_quota'],
  ]);
  const amounts = attempts.map(({ usage }) => usage.usd);
  assert.deepEqual(amounts, [2, 30, 3, 3, 3, 0, 2, 2, 3, 3, 3, 3, 3]);
  const { usd, unknown, partial } = costSummary(attempts);
  assert.deepEqual([usd, unknown, partial], [60, 0, 0]);
  assert.doesNotMatch(JSON.stringify(task), /"rates"|MODEL_KEY/);
});

test('a manual restart never accepts the late answer, changes a later role, or renews the repair budget', async () => {
  const h = createHandover(stock, connect);
  const old = only(
    await h.start({
      attempts: [],
      reworks: 1,
      retries: 1,
      repair: '小数を残す',
      usage: { input_tokens: 4, output_tokens: 3 },
    }),
    'implement',
  );
  const running = await h.current();
  const options = await choices(h.deps, running);
  const entry = options?.find((item) => item.stage === 'implement');
  assert.deepEqual(
    entry?.choices.map((c) => [c.provider, c.rates?.input]),
    [
      ['codex', 2],
      ['claude', 3],
    ],
  );
  assert.ok(!JSON.stringify(options).includes('MODEL_KEY'));
  assert.equal(entry?.restart, 1);
  const move = { revision: running.revision, stage: 'implement', provider: 'claude', when: 'restart' } as const;
  const { reassign } = staffing(h.deps);
  const cancelled = await reassign('task', move, requester);
  assert.equal(cancelled.state, 'stopping');
  assert.equal(cancelled.retries, 1);
  assert.equal(cancelled.reworks, 1);
  assert.deepEqual(cancelled.usage, running.usage);
  assert.deepEqual(cancelled.repair, running.repair);
  assert.equal(cancelled.renewed, running.renewed);
  await assert.rejects(reassign('task', move, requester), { code: 'conflict' });
  const changed = only(await h.reply(old, edit({ 'src/stock.ts': file('late\n') }), million), 'implement');
  assert.notEqual(changed.id, old.id);
  assert.equal(changed.agent.provider, 'claude');
  const resumed = await h.current();
  assert.equal(resumed.candidate, undefined);
  assert.deepEqual(
    resumed.attempts?.map((a) => [a.id, a.code, a.usage.status, a.usage.usd]),
    [[old.id, 'reassigned', 'unobserved', undefined]],
  );
  const test = only(await h.reply(changed, edit({ 'src/stock.ts': file('0\n') }), million), 'verify');
  const observe = await h.verify(test);
  assert.ok(observe.length > 0 && observe.every((a) => a.agent.provider === 'codex'));
  assert.equal((await h.current()).attempts?.[1]?.usage.usd, 3);
  const record = h.events.find((e) => e.kind === 'reassigned');
  assert.match(record?.detail ?? '', /Codex.*Claude Code/);
});

test('a future choice leaves the actual attempt running and can be withdrawn without changing the assignment', async () => {
  const h = createHandover(stock, connect);
  const task = only(await h.start({ attempts: [] }), 'implement');
  const { reassign } = staffing(h.deps);
  const current = await h.current();
  const input = { revision: current.revision, stage: 'observe', provider: 'claude', when: 'next' } as const;
  const chosen = await reassign('task', input, requester);
  assert.deepEqual(chosen.active, current.active);
  assert.deepEqual(chosen.acts?.at(-1)?.by, requester);
  const auto = await reassign('task', { ...input, revision: chosen.revision, provider: 'auto' }, requester);
  assert.equal(auto.preferences, undefined);
  await reassign('task', { ...input, revision: auto.revision }, requester);
  const checking = only(await h.reply(task, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const reviewers = await h.verify(checking);
  assert.ok(reviewers.length > 1);
  assert.ok(reviewers.every((r) => r.agent.provider === 'claude'));
  const judge = only(await h.observe(), 'decide');
  assert.equal(judge.agent.provider, 'codex');
});

for (const shared of [false, true])
  test(
    'reassign the remaining observations only after every old worker is gone (shared ' + shared + ')',
    async () => {
      const h = createHandover(stock, (config, pinned) => {
        connect(config, pinned);
        if (shared) pinned.backend.workspace = 'task';
      });
      const task = only(await h.start({ attempts: [] }), 'implement');
      const checking = only(await h.reply(task, edit({ 'src/stock.ts': file('0\n') }), million), 'verify');
      const initial = await h.verify(checking);
      assert.ok(initial.length >= 3);
      const pending = await h.reply(initial[0]!, { observation }, million);
      const before = await h.current();
      const old = new Set(h.environments);
      assert.equal(pending.length, initial.length - 1);
      const changed = await staffing(h.deps).reassign(
        'task',
        { stage: 'observe', when: 'restart', provider: 'claude', revision: before.revision },
        requester,
      );
      assert.deepEqual(changed.reports, before.reports);
      const after = await h.reply(pending[0]!, { observation }, million);
      assert.deepEqual(
        after.map((r) => r.input.lens),
        pending.map((r) => r.input.lens),
      );
      assert.ok(after.every((r) => r.agent.provider === 'claude' && !pending.some((p) => p.id === r.id)));
      assert.ok([...old].every((id) => !h.environments.has(id)));
      const now = await h.current();
      assert.equal(now.attempts?.filter((a) => a.code === 'reassigned').length, pending.length);
      assert.deepEqual(now.candidate, before.candidate);
      assert.deepEqual(now.checks, before.checks);
      assert.deepEqual(now.reports, before.reports);
      assert.deepEqual(now.usage, before.usage);
    },
  );

test('only registered assignments can be chosen and an unavailable replacement is never silently used', async () => {
  const h = createHandover(stock, connect);
  await h.start({ attempts: [] });
  const { reassign } = staffing(h.deps);
  const input = {
    revision: (await h.current()).revision,
    stage: 'implement',
    provider: 'claude',
    when: 'restart',
  } as const;
  for (const bad of [
    { model: 'unregistered' },
    { provider: 'unknown' },
    { stage: 'verify' },
    { when: 'instant' },
    { reasoning_effort: 'xhigh' },
  ]) {
    await assert.rejects(reassign('task', { ...input, ...bad } as typeof input, requester), {
      code: 'invalid',
    });
  }
  await assert.rejects(reassign('task', { ...input, stage: 'observe' }, requester), { code: 'action' });
  await assert.rejects(reassign('task', { ...input, provider: 'codex' }, requester), { code: 'action' });
  delete h.config.providers.claude;
  await assert.rejects(reassign('task', input, requester), { code: 'scope' });
  assert.equal((await h.current()).revision, input.revision);
});

test('each side is tried once for the same work, and a retry of a person continues there', async () => {
  const { act, current, reply, start } = createHandover(stock, connect);
  const first = only(await start({ attempts: [] }), 'implement');
  const second = only(await reply(first, { problem: quota }, million), 'implement');
  assert.deepEqual(await reply(second, { problem: expired }, million), []);
  const held = await current();
  assert.deepEqual([held.state, held.stage, held.runs], ['blocked', 'implement', 2]);
  assert.equal(held.problem?.code, 'providers_unavailable');

  const again = only(await act({ kind: 'retry' }), 'implement');
  assert.equal(again.agent.provider, 'codex');
  assert.deepEqual([again.input, again.files], [first.input, first.files]);
  assert.deepEqual((await current()).attempts, held.attempts);
});

test('a login that is missing before the first request costs nothing and moves the work on', async () => {
  const { current, secrets, start } = createHandover(stock, connect);
  secrets.subscription = async () => {
    throw new Error('login is missing');
  };
  const request = only(await start({ attempts: [] }), 'implement');
  assert.equal(request.agent.provider, 'claude');
  const { attempts = [] } = await current();
  assert.deepEqual(
    attempts.map(({ agent, code, usage }) => [agent.provider, code, usage]),
    [['codex', 'provider_auth', { status: 'unstarted', usd: 0 }]],
  );
});

test('a task with one side only waits for a person, and its amounts count as well', async () => {
  const { act, current, reply, start } = createHandover(stock, connectCodex);
  const first = only(await start({ attempts: [] }), 'implement');
  assert.deepEqual(await reply(first, { problem: quota }, million), []);
  const { attempts = [], problem, state } = await current();
  assert.deepEqual([state, problem?.code], ['blocked', 'providers_unavailable']);
  assert.equal(costSummary(attempts).usd, 2);
  assert.equal(only(await act({ kind: 'retry' }), 'implement').agent.provider, 'codex');
});

test('a task that was accepted without records neither changes sides nor gets any', async () => {
  const { current, reply, start } = createHandover(stock, connect);
  const first = only(await start(), 'implement');
  assert.equal(first.usage_details, undefined);
  assert.deepEqual(await reply(first, { problem: quota }, { input_tokens: 3, output_tokens: 2 }), []);
  const { attempts, problem, state } = await current();
  assert.deepEqual([state, problem, attempts], ['blocked', quota, undefined]);
});

test('an observer changes sides only after the verification, in an environment of its own', async () => {
  const checks = [
    ['npm', 'test'],
    ['npm', 'run', 'lint'],
  ];
  const project: PinnedProject = { ...stock, checks, overlap_observations: true };
  const { current, progress, reply, start, verify } = createHandover(project, connect);
  const author = only(await start({ attempts: [] }), 'implement');
  const checking = only(await reply(author, edit({ 'src/stock.ts': file('0\n') }), million), 'verify');
  const [verifying, failing, ...others] = await progress(checking, 1);
  const { workspace: used } = await current();

  // Here, the other side could still find the files and the login of the first one.
  const open = await reply(failing, { problem: quota }, million);
  assert.deepEqual(
    open.map(({ id }) => id),
    [verifying, ...others].map(({ id }) => id),
  );
  for (const request of others) await reply(request, { observation }, million);
  const successor = only(await verify(verifying), 'observe');
  assert.deepEqual([successor.agent.provider, successor.input.lens], ['claude', failing.input.lens]);
  const { verifications, workspace } = await current();
  assert.equal(verifications?.length, 1);
  assert.notEqual(workspace?.spec.runtime, used?.spec.runtime);

  const judge = only(await reply(successor, { observation }, million), 'decide');
  assert.deepEqual(Object.keys(judge.input.reports ?? {}).sort(), ['acceptance', 'maintenance', 'scope']);
});

test('an unmet obligation cannot be turned into an immediate restart while the other observations are pending', async () => {
  const h = createHandover(stock, connect);
  const task = only(await h.start({ attempts: [] }), 'implement');
  const checking = only(await h.reply(task, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const [first] = await h.verify(checking);
  const remaining = await h.reply(first, {
    unmet: [{ feature: '照会', reason: '条件に必要', done: '値を確認', remaining: '最新版を取得する' }],
  });
  assert.ok(remaining.length);
  const state = await h.current();
  assert.ok(state.unmet);
  const entry = (await choices(h.deps, state))?.find((e) => e.stage === 'observe');
  assert.equal(entry?.restart, 0);
  await assert.rejects(
    staffing(h.deps).reassign(
      state.id,
      { stage: 'observe', when: 'restart', revision: state.revision, provider: 'claude' },
      requester,
    ),
    { code: 'action' },
  );
  assert.deepEqual(await h.current(), state);
});

test('a provider selected by fallback is remembered even when it took over from a manual preference', async () => {
  const h = createHandover(stock, connect);
  const original = only(await h.start({ attempts: [] }), 'implement');
  await staffing(h.deps).reassign(
    'task',
    { stage: 'observe', provider: 'codex', when: 'next', revision: (await h.current()).revision },
    requester,
  );
  const checks = only(await h.reply(original, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const initial = await h.verify(checks);
  for (const o of initial) await h.reply(o, { problem: quota }, unstarted);
  const judge = only(await h.observe(), 'decide');
  assert.equal(judge.agent.provider, 'claude');
});

test('losing permission between a manual choice and reservation stops just the affected stage', async () => {
  const h = createHandover(stock, connect);
  const current = only(await h.start({ attempts: [] }), 'implement');
  await staffing(h.deps).reassign(
    'task',
    { stage: 'observe', provider: 'claude', when: 'next', revision: (await h.current()).revision },
    requester,
  );
  delete h.config.providers.claude;
  const checks = only(await h.reply(current, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  assert.deepEqual(await h.verify(checks), []);
  const held = await h.current();
  assert.equal(held.state, 'blocked');
  assert.equal(held.problem?.code, 'providers_unavailable');
  assert.equal(held.candidate?.id, current.id);
});

test('cleanup failure never makes remaining parallel attempts eligible to return their old answers', async () => {
  const h = createHandover(stock, connect);
  const first = only(await h.start({ attempts: [] }), 'implement');
  const checks = only(await h.reply(first, edit({ 'src/stock.ts': file('0\n') })), 'verify');
  const observers = await h.verify(checks);
  const remove = h.backend.remove;
  h.backend.remove = async () => {
    throw Object.assign(new Error('remove'), { code: 'configuration' });
  };
  await staffing(h.deps).reassign(
    'task',
    { stage: 'observe', provider: 'claude', when: 'restart', revision: (await h.current()).revision },
    requester,
  );
  await h.settle();
  const held = await h.current();
  assert.equal(held.state, 'blocked');
  assert.equal(held.after, 'queued');
  h.backend.remove = remove;
  await h.reply(observers[1], { observation });
  const fresh = await h.act({ kind: 'cleanup' });
  assert.equal(fresh.length, observers.length);
  assert.ok(fresh.every((job) => job.agent.provider === 'claude'));
  assert.equal((await h.current()).reports?.length ?? 0, 0);
});
