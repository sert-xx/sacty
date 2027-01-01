import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Auth, Config, Denial, Material, ProviderName } from '@sacty/contracts/config';
import { Outage } from '@sacty/contracts/job';
import type { Stage } from '@sacty/contracts/policy';
import type { Attempt, AttemptRecord, Pinned, Space, Task } from '@sacty/contracts/task';

import {
  assignTogether,
  chooseProvider,
  describeHandover,
  isOutage,
  keepsProhibitions,
  needsFreshSpace,
  reliedProviders,
  versionAuthor,
  type Work,
} from '../src/switching.js';
import { accepted, candidate, type Accepted } from './project/support.js';

const auth: Auth = { mode: 'subscription', secret: 'private-ref' };
const names = { implement: 'author', observe: 'author', decide: 'lead' };
const work: Work = { stage: 'implement', digest: 'd1' };

function agentsOf(provider: ProviderName): Config['agents'] {
  return { lead: { provider, model: `${provider}-lead` }, author: { provider, model: `${provider}-author` } };
}

function rolesOf(provider: ProviderName): Pinned['roles'] {
  const { author, lead } = agentsOf(provider);
  const writer = { agent: author, auth };
  return { implement: writer, observe: writer, decide: { agent: lead, auth } };
}

/** A new task that was accepted while both providers were connected. It starts with Codex. */
function connected(attempts: AttemptRecord[] = []): Accepted {
  const { config, task, pinned } = accepted();
  Object.assign(config, {
    providers: { codex: { auth }, claude: { auth } },
    agents: agentsOf('codex'),
    alternates: agentsOf('claude'),
  });
  Object.assign(pinned, { roles: rolesOf('codex'), alternates: rolesOf('claude') });
  return structuredClone({ config, pinned, task: { ...task, agent_names: names, attempts } });
}

function row(provider: ProviderName, code?: string, changes: Partial<AttemptRecord> = {}): AttemptRecord {
  return {
    id: `${provider}-${code ?? 'accepted'}`,
    revision: 2,
    ...work,
    agent: { provider, auth: 'subscription' },
    started: 0,
    ...(code !== undefined && { code }),
    usage: { status: 'undetailed' },
    ...changes,
  };
}

/** The provider for a work, or `held` if the task has to stop. */
function chosen({ config, task, pinned }: Accepted, wanted: Work = work): ProviderName | 'held' {
  const choice = chooseProvider(task, wanted, pinned, config);
  return 'provider' in choice ? choice.provider : 'held';
}

function reasonOf({ config, task, pinned }: Accepted): string {
  const choice = chooseProvider(task, work, pinned, config);
  assert.ok('problem' in choice);
  assert.equal(choice.problem.code, 'providers_unavailable');
  assert.doesNotMatch(choice.problem.message, /private-ref/);
  return choice.problem.message;
}

function guided(denials: Denial[], pack?: string): Material {
  return { rules: [], skills: {}, denials, pack };
}

const push: Denial = { provider: 'codex', source: 'team/rules', command: ['git', 'push'] };
const fetching: Denial = { provider: 'claude', source: 'team/rules', rule: 'WebFetch' };

test('the last successful provider comes first, and each can fail once for the same work', () => {
  const both = [row('codex', 'provider_quota'), row('claude', 'provider_auth')];
  const elsewhere = { digest: 'd0' };
  const cases: [string, AttemptRecord[], ProviderName | 'held'][] = [
    ['nothing has run', [], 'codex'],
    ['from Codex', [row('codex', 'provider_quota')], 'claude'],
    ['Claude Code has worked before', [row('claude', undefined, elsewhere)], 'claude'],
    ['from Claude Code', [row('claude', undefined, elsewhere), row('claude', 'provider_quota')], 'codex'],
    ['both', both, 'held'],
    ['both, in the other order', both.toReversed(), 'held'],
    // Another provider may not be used to get around an ordinary failure.
    ['the second one replied in a wrong form', [both[0], row('claude', 'invalid_output')], 'claude'],
  ];
  for (const [name, attempts, expected] of cases) assert.equal(chosen(connected(attempts)), expected, name);
});

test('only a person gives a provider another try', () => {
  const world = connected([
    row('codex', 'provider_quota', { revision: 5 }),
    row('claude', 'provider_quota', { revision: 7 }),
  ]);
  const cases: [number | undefined, ProviderName | 'held'][] = [
    [undefined, 'held'],
    [4, 'held'],
    [6, 'codex'],
    [8, 'codex'],
  ];
  for (const [renewed, expected] of cases) {
    assert.equal(chosen({ ...world, task: { ...world.task, renewed } }), expected, `${renewed}`);
  }
  // A failure after the decision counts again.
  const again = row('codex', 'provider_quota', { revision: 9 });
  const task = { ...world.task, renewed: 8, attempts: [...(world.task.attempts ?? []), again] };
  assert.equal(chosen({ ...world, task }), 'claude');
});

test('another stage, version, lens or part is another work', () => {
  const failed: Work = { stage: 'observe', digest: 'd1', lens: 'scope' };
  const world = connected([row('codex', 'provider_quota', failed)]);
  assert.equal(chosen(world, failed), 'claude');
  const others: Work[] = [
    { ...failed, digest: 'd2' },
    { ...failed, lens: 'acceptance' },
    { stage: 'decide', digest: 'd1' },
  ];
  for (const other of others) assert.equal(chosen(world, other), 'codex', JSON.stringify(other));

  const parts = connected([row('codex', 'provider_quota', { part: 1 })]);
  assert.equal(chosen(parts, { ...work, part: 1 }), 'claude');
  assert.equal(chosen(parts, { ...work, part: 2 }), 'codex');
});

test('nothing but the four certain codes leads to another provider', () => {
  const codes = ['provider_missing', 'provider_auth', 'provider_model', 'provider_quota'];
  assert.deepEqual(Object.values(Outage), codes);
  for (const code of codes) assert.equal(chosen(connected([row('codex', code)])), 'claude', code);

  const failures = 'auth limit cli process timeout deadline lost backend residual_process invalid_output';
  const stops = 'scope context credential_output turn_limit output_limit too_large revoked forbidden unknown';
  const similar = ['', 'rate limit exceeded', 'PROVIDER_QUOTA', 'provider_quota ', 'providers_unavailable'];
  for (const code of [...failures.split(' '), ...stops.split(' '), ...similar]) {
    assert.equal(chosen(connected([row('codex', code)])), 'codex', code);
  }

  // Nobody knows what an attempt has done if its result was never received.
  const lost = row('codex', 'provider_quota', { usage: { status: 'unobserved' } });
  assert.equal(isOutage(lost), false);
  assert.equal(chosen(connected([lost])), 'codex');
});

test('a task that has only one provider, or no records, never changes it', () => {
  const single = connected([row('codex', 'provider_quota')]);
  delete single.pinned.alternates;
  assert.equal(chosen(single), 'held');

  const earlier = connected();
  delete earlier.task.attempts;
  assert.equal(chosen(earlier), 'codex');
  delete earlier.config.providers.codex;
  assert.equal(chosen(earlier), 'held');
});

test('a provider that is not permitted any more is left out', () => {
  const world = connected([row('codex', 'provider_quota')]);
  delete world.config.providers.claude;
  const reason = reasonOf(world);
  assert.match(reason, /Codex は利用上限/);
  assert.doesNotMatch(reason, /Claude Code/);

  const unused = connected();
  delete unused.config.providers.codex;
  assert.equal(chosen(unused), 'claude');
});

test('the work stops rather than losing a prohibition of one CLI', () => {
  const fromClaude = [row('claude', undefined, { digest: 'd0' }), row('claude', 'provider_quota')];
  const fromCodex = [row('codex', 'provider_quota')];
  const cases: [string, AttemptRecord[], Material, ProviderName | 'held'][] = [
    ['Claude Code has no shell', fromCodex, guided([push]), 'claude'],
    ['a helper could run the command', fromCodex, guided([push], 'pack'), 'held'],
    ['Codex cannot keep the rule', fromClaude, guided([fetching]), 'held'],
    ['a rule for a tool is no exception', fromClaude, guided([{ ...fetching, rule: 'mcp__stock__*' }]), 'held'],
    ['the rule is not about the one that failed', fromCodex, guided([fetching]), 'claude'],
  ];
  for (const [name, attempts, material, expected] of cases) {
    const world = connected(attempts);
    world.pinned.context = { implement: material };
    assert.equal(chosen(world), expected, name);
  }
  const world = connected(fromClaude);
  world.pinned.context = { implement: guided([fetching]) };
  assert.match(reasonOf(world), /Claude Code は利用上限.*Codex では.*禁止/);
});

test('a later stage only stays with the successor if that one keeps the rules there as well', () => {
  const world = connected([row('codex', 'provider_quota'), row('claude')]);
  const next: Work = { stage: 'decide', digest: 'd2' };
  assert.equal(chosen(world, next), 'claude');
  world.pinned.context = { decide: guided([push], 'pack') };
  assert.equal(chosen(world, next), 'codex');

  // An observer follows the rules for a review.
  const observing: Work = { stage: 'observe', digest: 'd2', lens: 'scope' };
  assert.equal(chosen(world, observing), 'claude');
  world.pinned.context = { review: guided([push], 'pack') };
  assert.equal(chosen(world, observing), 'codex');
});

test('a task refuses exactly the handovers that people were told about', () => {
  const working: Stage[] = ['implement', 'observe', 'decide'];
  const editing: Denial = { ...fetching, rule: 'Edit(**)' };
  const cases: [string, Material, Stage[]][] = [
    ['nothing is lost', guided([push]), []],
    ['a helper could run the command', guided([push], 'pack'), working],
    ['Claude Code cannot edit', guided([editing]), ['implement']],
  ];
  for (const [name, material, held] of cases) {
    const context = { implement: material, review: material, decide: material };
    const told = working.filter(
      (stage) => !keepsProhibitions(context, stage, { provider: 'codex' }, { provider: 'claude' }),
    );
    const stopped = working.filter((stage) => {
      const world = connected([row('codex', 'provider_quota', { stage })]);
      world.pinned.context = context;
      return chosen(world, { stage, digest: 'd1' }) === 'held';
    });
    assert.deepEqual([told, stopped], [held, held], name);
  }
});

test('attempts that share an environment all get the same provider', () => {
  const parts = [1, 2, 3].map((part) => ({ ...work, part }));
  const together = (attempts: AttemptRecord[]): [ProviderName, number[]] | 'held' => {
    const { config, task, pinned } = connected(attempts);
    const reservation = assignTogether(task, parts, pinned, config);
    if ('problem' in reservation) return 'held';
    return [reservation.provider, reservation.works.map(({ part }) => part)];
  };
  const out = (provider: ProviderName, part: number): AttemptRecord =>
    row(provider, 'provider_quota', { id: `${provider}-${part}`, part });

  assert.deepEqual(together([]), ['codex', [1, 2, 3]]);
  assert.deepEqual(together([out('codex', 1), out('codex', 2)]), ['claude', [1, 2]]);
  assert.deepEqual(together([out('codex', 2)]), ['codex', [1, 3]]);
  // Once the successor has delivered, the rest follows it.
  assert.deepEqual(together([out('codex', 1), row('claude', undefined, { part: 1 })]), ['claude', [1, 2, 3]]);
  assert.equal(together([out('codex', 2), out('claude', 2)]), 'held');

  const { config, task, pinned } = connected();
  assert.throws(() => assignTogether(task, [], pinned, config), TypeError);
});

test('an environment is not handed from one provider to the other', () => {
  const workspace: Space = {
    spec: { id: 'space', image: 'worker', stage: 'implement', ttl_seconds: 60 },
    loaded: true,
    expires: 1,
  };
  const attempts = [row('claude'), row('codex', 'provider_quota')];
  assert.equal(needsFreshSpace({ attempts, workspace }, 'claude'), true);
  assert.equal(needsFreshSpace({ attempts, workspace }, 'codex'), false);
  // After the removal, the next attempt starts instead of removing it again.
  assert.equal(needsFreshSpace({ attempts }, 'claude'), false);
  assert.equal(needsFreshSpace({ attempts: [], workspace }, 'claude'), false);
  assert.equal(needsFreshSpace({ workspace }, 'claude'), false);
});

test('a running attempt that names no agent relies on the one that its stage starts with', () => {
  const running = (stage: Stage, provider?: ProviderName): Attempt => ({
    spec: { id: 'running', image: 'worker', stage, ttl_seconds: 60 },
    agent: provider && { provider, auth: 'subscription' },
    digest: 'd1',
    started: 0,
    deadline: 1,
    created: true,
    confirmed: true,
    dispatched: true,
  });
  const { task, pinned } = connected([row('codex', 'provider_quota')]);
  const cases: [Partial<Task>, ProviderName[] | undefined][] = [
    [{}, []],
    [{ active: running('implement') }, ['codex']],
    [{ active: running('implement', 'claude') }, ['claude']],
    // A verification has no agent, but the observer beside it does.
    [{ active: running('verify') }, []],
    [{ active: running('verify'), peers: [running('observe')] }, ['codex']],
    [{ active: running('implement'), attempts: undefined }, undefined],
  ];
  for (const [index, [changes, expected]] of cases.entries()) {
    assert.deepEqual(reliedProviders({ ...task, ...changes }, pinned), expected, `${index + 1}`);
  }
});

test('the author of a version is the provider that has completed it', () => {
  const { pinned } = connected();
  const version = candidate('src/stock.ts');
  const own = row('claude', undefined, { id: version.id });
  const later = row('codex', undefined, { id: 'later', stage: 'observe' });
  assert.equal(versionAuthor({ candidate: version, attempts: [own, later] }, pinned), 'claude');
  assert.equal(versionAuthor({ candidate: version, attempts: [later] }, pinned), undefined);
  // Nobody can have taken over without a record.
  for (const attempts of [undefined, []]) {
    assert.equal(versionAuthor({ candidate: version, attempts }, pinned), 'codex');
  }
});

test('people learn why the provider changes and who has to do something', () => {
  const quota = describeHandover(row('codex', 'provider_quota'), 'claude');
  assert.equal(quota, 'Codex は利用上限に達しています。同じ工程を Claude Code で続けます。');
  assert.match(
    describeHandover(row('claude', 'provider_auth'), 'codex'),
    /Codex で続けます。運用者が.*ログイン/,
  );
  assert.throws(() => describeHandover(row('codex', 'limit'), 'claude'), TypeError);

  const reason = reasonOf(connected([row('codex', 'provider_missing'), row('claude', 'provider_model')]));
  assert.match(reason, /Codex は実行環境に入っていません.*Claude Code は指定のモデルを使えません/);
  assert.match(reason, /再試行してください。完了済みの成果は残り/);
  // Another image needs a new request, so a retry is only advised for the other case.
  assert.match(reason, /替えた場合は、再試行ではなく新しい依頼.*替えない場合は、使える状態に戻してから再試行/);
  const waiting = reasonOf(connected([row('codex', 'provider_quota'), row('claude', 'provider_auth')]));
  assert.match(waiting, /。使える状態に戻してから再試行してください/);
  assert.doesNotMatch(waiting, /イメージ|新しい依頼/);
});

test('a login that could not be read is not described as refused', () => {
  const unread = row('codex', 'provider_auth', { usage: { status: 'unstarted', usd: 0 } });
  const refused = row('codex', 'provider_auth');
  const cause = /Codex の認証情報を用意できず、この試行では AI に何も送信していません/;
  const advice = /一時的な不調でも起きます。運用者が、.*先に確かめ、.*不備があるときだけ更新/;
  // Whether the work goes on or waits, the reason is the same.
  const waiting = reasonOf(connected([unread, row('claude', 'provider_quota')]));
  for (const text of [describeHandover(unread, 'claude'), waiting]) {
    assert.match(text, cause);
    assert.match(text, advice);
    assert.doesNotMatch(text, /認証を使えません|鍵を更新/);
  }
  assert.match(describeHandover(refused, 'claude'), /Codex は認証を使えません。.*ログインか鍵を更新/);
  assert.doesNotMatch(describeHandover(refused, 'claude'), /一時的|送信していません/);

  // Only the words differ. Neither the next provider nor the number of tries does.
  for (const failed of [unread, refused]) assert.equal(chosen(connected([failed])), 'claude');
});
