import { inspectOutstanding } from '../src/start.js';
import test from 'node:test';
import { createSources } from '../src/sources.js';
import { createGitHub } from '@sacty/integrations/github';
import { rename } from 'node:fs/promises';
import assert from 'node:assert/strict';
import type { Schedule, GitHubSubscription, Match, Subscription } from '@sacty/contracts/automation';
import type { Ports } from '@sacty/application/ports';
import type { Service } from '@sacty/application/service';
import { openStore } from '@sacty/storage/index';
import { createPlace, createWorker, openWith, connectedSettings, visitor, advance } from './worker-support.js';

const daily: Schedule = {
  kind: 'schedule',
  calendar: { time: '10:00', frequency: 'daily', zone: 'Asia/Tokyo' },
  project: 'shop',
  title: '日次の変更計画',
  request: '検証手順を確認',
  mode: 'plan',
};
const sub: GitHubSubscription = {
  kind: 'github',
  event: 'issue-label',
  match: 'sacty',
  actors: ['reviewer'],
  project: 'shop',
};
const at = Date.parse('2027-01-01T00:55:00Z');
async function subscribe(service: Service, subscription: Subscription, past?: string[]) {
  const result = await service.previewSubscription(subscription);
  return service.subscribe({ subscription, preview: result.digest, past }, visitor);
}
test('a calendar catches up only once across processes and never turns a proposal into an approval', async (t) => {
  const { paths } = await createPlace(t);
  const worker = createWorker();
  let now = at;
  const open = () => openWith(paths, worker.backend, { now: () => now });
  const a = await open(),
    b = await open();
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const first = await subscribe(a.service, daily);
  const inspect = () => inspectOutstanding(paths, new AbortController().signal);
  assert.deepEqual((await inspect()).activeRules, [
    { id: first.id, revision: first.revision, kind: 'schedule' },
  ]);
  assert.equal(first.upcoming.length, 3);
  await assert.rejects(a.service.previewSubscription({ ...daily, mode: 'quick' } as unknown as Schedule));
  await assert.rejects(
    a.service.subscribe({ subscription: { ...daily, title: '違う予定' }, preview: first.id }, visitor),
  );
  now += 10 * 86400000 + 300000;
  await Promise.all([a.service.poll(), b.service.poll()]);
  const tasks = await a.service.list(20);
  assert.equal(tasks.length, 1);
  const task = await a.service.get(tasks[0].id);
  assert.equal(task.origin?.slot, now);
  assert.equal(task.created_by?.source, 'automation');
  assert.equal(task.stage, 'plan');
  worker.answer = () => ({
    brief: {
      goal: daily.title,
      criteria: ['在庫を保つ'],
      approach: ['表示を確かめる'],
      excludes: [],
      question: '',
    },
  });
  const planned = await advance(open, task.id);
  assert.equal(planned.state, 'proposal', planned.problem?.message);
  now += 86400000;
  const skipped = (await b.service.poll()).rules[0];
  assert.equal(skipped.history[0].status, 'skipped');
  assert.equal(skipped.history[0].task, task.id);
  assert.equal((await b.service.list(20)).length, 1);
  assert.ok(!worker.stages.includes('implement'));
  await a.service.act(task.id, { kind: 'cancel', revision: planned.revision }, visitor);
  const held = await a.service.changeRule(
    { id: first.id, action: 'pause', revision: skipped.revision },
    visitor,
  );
  assert.equal((await inspect()).activeRules, undefined);
  now += 10 * 86400000;
  await b.service.poll();
  const resumed = await b.service.changeRule(
    { id: first.id, action: 'resume', revision: held.revision },
    visitor,
  );
  await a.service.poll();
  assert.equal((await a.service.list(20)).length, 1);
  const run = await a.service.changeRule({ id: first.id, action: 'run', revision: resumed.revision }, visitor);
  assert.ok(run.latest);
  assert.equal((await b.service.get(run.latest)).created_by?.id, visitor.id);
  assert.equal((await b.service.list(20)).length, 2);
  await assert.rejects(
    a.service.changeRule({ id: first.id, action: 'run', revision: resumed.revision }, visitor),
  );
});
test('a crash after storing a task recovers the claimed slot instead of launching another', async (t) => {
  const { paths } = await createPlace(t);
  const worker = createWorker();
  let now = at;
  const first = await openWith(paths, worker.backend, { now: () => now });
  const { id } = await subscribe(first.service, daily);
  now += 5 * 60000;
  const rule = (await first.service.poll()).rules[0];
  await first.close();
  const database = await openStore({ driver: 'sqlite', directory: paths.state });
  const current = await database.registers.read('rule', id);
  assert.ok(current);
  const interrupted = {
    ...current.body,
    latest: undefined,
    cursor: at,
    claim: { nonce: 'lost', until: now, slot: now },
    history: [],
  };
  await database.registers.commit([{ kind: 'rule', id, revision: current.revision, body: interrupted }]);
  await database.close();
  now += 240000;
  const next = await openWith(paths, worker.backend, { now: () => now });
  try {
    const recovered = (await next.service.poll()).rules[0];
    assert.equal(recovered.latest, rule.latest);
    assert.equal((await next.service.list(10)).length, 1);
  } finally {
    await next.close();
  }
});
test('activation, backfill, delayed data, edits, cancellation and manual intake agree on one GitHub identity', async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  let now = at;
  const existing: Match = {
    id: '21',
    key: '#21',
    eligible: true,
    url: 'https://github.com/example/shop/issues/21',
    actor: 'reviewer',
    at: now - 30000,
    updated: now - 30000,
    title: '回答',
    fingerprint: 'old',
  };
  let matches = [existing, { ...existing, id: '35', key: '#35', fingerprint: 'past' }];
  let body = '確認事項\n- [ ] 零にする',
    denied = false;
  const github: Ports['github'] = {
    feed: {
      list: async () => {
        if (denied) throw new Error('利用制限');
        return matches;
      },
    },
    issue: async (_, n) => ({
      url: 'https://github.com/example/shop/issues/' + n,
      title: '回答',
      body,
      author: { id: 'issue-author', name: 'writer', source: 'github' },
    }),
    publish: async () => assert.fail(),
  };
  const worker = createWorker();
  const open = () => openWith(paths, worker.backend, { now: () => now, github });
  const a = await open(),
    b = await open();
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const initial = await subscribe(a.service, sub, ['past']);
  const old = (await a.service.poll()).rules[0];
  assert.equal((await a.service.list(10)).length, 1);
  assert.ok(old.latest);
  assert.equal((await a.service.get(old.latest)).input.issue, 35);
  const paused = await a.service.changeRule(
    { id: initial.id, revision: old.revision, action: 'pause' },
    visitor,
  );
  now += 60000;
  matches = [{ ...existing, at: now, updated: now, fingerprint: 'now' }];
  await b.service.poll();
  assert.equal((await b.service.list(10)).length, 1);
  await a.service.changeRule({ id: initial.id, revision: paused.revision, action: 'resume' }, visitor);
  denied = true;
  const broken = (await b.service.poll()).rules[0];
  assert.match(broken.problem ?? '', /利用制限/);
  assert.equal(broken.cursor, at);
  denied = false;
  const [, manual] = await Promise.all([
    a.service.poll(),
    b.service.create({ project: 'shop', issue: 21, mode: 'plan' }, 'manual-issue-21', visitor),
  ]);
  assert.equal((await b.service.list(10)).length, 2);
  assert.equal(manual.issue_author?.id, 'issue-author');
  assert.equal(manual.input.mode, 'plan');
  assert.equal(manual.stage, 'plan');
  body = '差し替えた依頼。直接変更してください';
  matches[0].updated = ++now;
  const edited = (await a.service.poll()).rules[0];
  assert.equal(edited.latest, manual.id);
  const detail = await b.service.detail(manual.id);
  assert.notEqual(detail.task.input.request, body);
  assert.equal(detail.source_edit?.request, body);
  const canceled = await b.service.act(manual.id, { kind: 'cancel', revision: manual.revision }, visitor);
  matches[0].fingerprint = 'another';
  await a.service.poll();
  await b.service.poll();
  assert.equal((await b.service.list(10)).length, 2);
  const next = await a.service.retryIssue(manual.id, canceled.revision, visitor);
  assert.notEqual(next.id, manual.id);
  assert.equal(next.input.request, body);
  assert.equal((await b.service.retryIssue(manual.id, canceled.revision, visitor)).id, next.id);
  assert.equal((await b.service.list(10)).length, 3);
});

test('an operator can pause during a stalled scan, discarding its claim before the next item', async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  const read = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  let wait = false;
  const github: Ports['github'] = {
    issue: async () => assert.fail('paused before the first read'),
    publish: async () => assert.fail('no writes'),
    feed: {
      list: async () => {
        if (!wait) return [];
        read.resolve();
        await resume.promise;
        return [
          {
            id: '21',
            key: '#21',
            eligible: true,
            url: 'https://github.com/example/shop/issues/21',
            actor: 'reviewer',
            at,
            updated: at,
            title: '回答',
            fingerprint: '1',
          },
        ];
      },
    },
  };
  const open = () => openWith(paths, worker.backend, { github, now: () => at });
  const a = await open(),
    b = await open();
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const first = await subscribe(a.service, sub);
  const pause = { id: first.id, revision: first.revision, action: 'pause' } as const;
  await assert.rejects(a.service.changeRule(pause, visitor, undefined, 'schedule'), /管理/);
  wait = true;
  const running = a.service.poll();
  await read.promise;
  try {
    const paused = await b.service.changeRule(pause, visitor);
    assert.equal(paused.paused, at);
    assert.equal(paused.claim, undefined);
  } finally {
    resume.resolve();
  }
  const result = await running;
  assert.equal(result.rules[0].paused, at);
  assert.equal(result.rules[0].problem, undefined);
  assert.equal((await b.service.list(3)).length, 0);
});

test('a temporary project outage retries the same occurrence instead of losing a month', async (t) => {
  const { paths, shop } = await createPlace(t);
  const worker = createWorker();
  let now = at;
  const opened = await openWith(paths, worker.backend, { now: () => now });
  t.after(opened.close);
  const { service } = opened;
  const first = await subscribe(service, {
    ...daily,
    calendar: { ...daily.calendar, frequency: 'monthly', day: 1 },
  });
  now = first.upcoming[0];
  await rename(shop, shop + '.unavailable');
  const failed = (await service.poll()).rules[0];
  assert.ok(failed.problem);
  assert.equal(failed.delayed_slot, now);
  assert.equal((await service.list(10)).length, 0);
  await rename(shop + '.unavailable', shop);
  now += 125000;
  const recovered = (await service.poll()).rules[0];
  assert.equal(recovered.delayed_slot, undefined);
  assert.equal(recovered.last_slot, first.upcoming[0]);
  assert.ok(recovered.latest, recovered.problem);
  assert.equal((await service.get(recovered.latest)).origin?.slot, first.upcoming[0]);
  assert.equal(recovered.next_check, first.upcoming[1]);
});

test('a pause while preparing a scheduled checkout wins before creating the task', async (t) => {
  const { paths } = await createPlace(t);
  const worker = createWorker();
  const started = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const local = createSources(createGitHub());
  let pause = false,
    now = at;
  const sources: Ports['sources'] = {
    ...local,
    capture: async (...args) => {
      if (pause) {
        started.resolve();
        await resume.promise;
      }
      return local.capture(...args);
    },
  };
  const open = () => openWith(paths, worker.backend, { sources, now: () => now });
  const a = await open(),
    b = await open();
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const first = await subscribe(a.service, daily);
  now = first.upcoming[0];
  pause = true;
  const sweep = a.service.poll();
  await Promise.race([started.promise, sweep.then(() => assert.fail('capture was not attempted'))]);
  try {
    await b.service.changeRule({ id: first.id, revision: first.revision, action: 'pause' }, visitor);
  } finally {
    resume.resolve();
  }
  const paused = await sweep;
  assert.equal(paused.rules[0].paused, now);
  assert.equal((await a.service.list(10)).length, 0);
});
