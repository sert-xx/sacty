import { DamagedTaskError } from '@sacty/contracts/store';
import { DatabaseSync } from 'node:sqlite';
import { index, validateSource, validateSpec } from '@sacty/domain/job';
import { createRounds } from '@sacty/application/pulls/rounds';
import { openTasks } from '@sacty/application/tasks';
import { openStore } from '@sacty/storage/index';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BundleRequest } from '@sacty/contracts/bundles';
import type { Request } from '@sacty/contracts/job';
import type { Ports } from '@sacty/application/ports';
import { loadSettings } from '../src/settings.js';
import { definition, place, url } from './registered-support.js';
import { git } from './support.js';
import { commitStock, connect, createWorker, visitor, criterion } from './worker-support.js';

const request: BundleRequest = {
  project: 'stock',
  title: '在庫を表示する',
  request: '依頼数がなくても表示する',
  targets: [
    { target: 'web', role: 'change', after: ['api'], environment: 'node' },
    { target: 'api', role: 'change', environment: 'node' },
    { target: 'spec', role: 'reference' },
  ],
};
const brief = {
  goal: '在庫を表示する',
  criteria: [criterion],
  approach: ['API は項目を追加する', '古い表示でも動く', 'API の後に画面を適用する'],
  excludes: ['仕様書の変更'],
  question: '',
};
const operator = { ...visitor, id: 'decider' };
async function fixture(t: TestContext, shared = false) {
  const { dir, put } = await place(t);
  const checkouts: Record<string, string> = {};
  const repos: Record<string, unknown> = {};
  for (const name of ['api', 'web', 'spec']) {
    const code = join(dir, name);
    await mkdir(join(code, 'src'), { recursive: true });
    git(code, 'init', '-q', '--template=', '--initial-branch=main');
    await commitStock(code, '5\n');
    const repository = 'https://github.com/example/' + name + '.git';
    checkouts[repository] = code;
    repos[name] = { repository, branch: 'main', environments: ['node'] };
  }
  await put({
    'sacty.project.yaml': definition,
    'rules.md': '在庫数は推測しない',
    'repositories.yaml':
      'repositories: ' +
      JSON.stringify(repos) +
      '\ncombinations:\n  call: {targets: [api, web], environment: pair, checks: [[node, web/client.js]]}\n  contract: {targets: [api, spec], environment: pair, checks: [[node, api/check.js]]}\n',
  });
  const paths = { config: join(dir, 'operation.yaml'), state: join(dir, 'state') };
  await writeFile(
    paths.config,
    [
      'version: 1',
      'defaults: {backend: local, concurrency: 3}',
      "providers: {codex: {auth: {mode: api-key, secret: 'env:SACTY_TEST_UNSET_KEY'}}}",
      "backends: {local: {kind: docker, image: 'worker:test'" + (shared ? ', workspace: task' : '') + '}}',
      'jira: {tickets: {edition: cloud, url: "https://tracker.example.test", email: "demo@example.test", token: "env:DEMO_JIRA", projects: [stock], spaces: [SHOP], report: true}}',
      'environments:',
      "  node: {image: 'worker:test', checks: [[node, --test]]}",
      "  pair: {image: 'worker:pair', selectable_checks: [[node, web/client.js], [node, api/check.js]]}",
      'git_access:',
      '  repositories: ' + JSON.stringify([url, ...Object.keys(checkouts)]),
      '  checkouts: ' + JSON.stringify(checkouts),
    ].join('\n'),
  );
  const { config } = await loadSettings(paths, {
    HOME: dir,
    SACTY_PROJECTS_JSON: JSON.stringify({ stock: url }),
  });
  const worker = createWorker();
  if (shared)
    worker.backend.load = async (spec, source) => {
      validateSpec(spec);
      assert.ok(spec.runtime);
      assert.ok(spec.instance);
      validateSource(source, false);
      assert.ok(source.files);
      return index({ commit: source.commit, files: source.files, excluded: 0 }, source.pack);
    };
  worker.stock = '0\n';
  const requests: Request[] = [];
  const sent: string[] = [];
  const merged = new Set<string>();
  const failures = new Set<string>();
  const github: Ports['github'] = {
    issue: async () => assert.fail('unexpected issue'),
    publish: async ({ task }) => {
      sent.push(task.input.target ?? '');
      return 'https://github.com/' + task.github + '/pull/1';
    },
    inspectPullRequest: async ({ task }) => ({
      head: 'a'.repeat(40),
      status: merged.has(task.input.target ?? '') ? 'merged' : 'open',
      draft: true,
    }),
  };
  worker.answer = (job) => {
    requests.push(job);
    if (job.stage === 'respond')
      return {
        response: {
          answer: '既存の数量は整数です。',
          reason: '仕様を調査しました',
          unknowns: ['表示側は適用前です'],
          assumptions: [],
          evidence: [],
        },
      };
    if (job.stage === 'plan') return { brief };
    if (job.stage === 'verify' && job.checks?.some((c) => failures.has(c[1] ?? '')))
      return {
        checks: job.checks.map((command) => ({
          command,
          exit: 1,
          output: 'incompatible',
          truncated: false,
          duration_ms: 2,
        })),
      };
    return;
  };
  const open = async (jira?: Ports['jira'], now = Date.now) => {
    const app = await connect(config, paths.state, worker.backend, { github, jira, now });
    t.after(app.close);
    return app.service;
  };
  return { open, worker, requests, sent, merged, failures, github, paths, config };
}

test('one request fixes every base together, one approval releases dependencies and one merge never delivers the pair', async (t) => {
  const f = await fixture(t);
  const server = await f.open();
  const root = await server.startBundle(request, 'bundle', visitor);
  assert.equal(root.bundle?.members.length, 3);
  assert.equal((await server.startBundle(request, 'bundle', visitor)).id, root.id);
  await assert.rejects(server.startBundle({ ...request, title: '別の依頼' }, 'bundle', visitor));
  assert.equal((await server.list(20)).length, 1);
  assert.equal((await server.rows(10))[0]?.id, root.id);
  await server.work(true);
  const plan = await server.get(root.id);
  const initial = await server.detail(root.id);
  assert.equal(
    plan.state,
    'proposal',
    JSON.stringify([plan.problem, plan.bundle?.issue, initial.coordination?.targets]),
  );
  assert.ok(
    f.requests.some((job) => job.stage === 'plan' && job.input.request.includes('既存の数量は整数です')),
  );
  assert.deepEqual(f.sent, []);
  for (const item of initial.coordination!.targets) {
    await assert.rejects(server.act(item.id, { kind: 'approve', revision: item.revision }, visitor));
  }
  const edited = { ...brief, criteria: ['ゼロは空欄にしない'] };
  const approve = { brief, revision: plan.revision, order: ['api', 'web'], revisions: { web: edited } };
  await server.approveBundle(root.id, approve, operator);
  await assert.rejects(server.approveBundle(root.id, approve, operator));
  const worker = await f.open();
  f.failures.add('web/client.js');
  await worker.work(true);
  const view = await worker.detail(root.id);
  assert.deepEqual(
    f.sent,
    ['api', 'web'],
    JSON.stringify([view.task.bundle?.issue, view.coordination?.targets]),
  );
  assert.deepEqual(view.coordination?.targets.find((t) => t.target === 'web')?.proposal, edited);
  assert.equal(view.coordination?.verified, false);
  assert.deepEqual(
    view.coordination?.tests.map((row) => row.status),
    ['fail', 'pass'],
  );
  const files = f.requests.filter((job) => job.checks?.[0]?.[1] === 'web/client.js').at(-1)?.files;
  assert.ok(files);
  assert.equal(Buffer.from(files['web/src/stock.txt']!.data, 'base64').toString(), '0\n');
  assert.equal(Buffer.from(files['api/src/stock.txt']!.data, 'base64').toString(), '0\n');
  assert.equal(files['spec/src/stock.txt'], undefined);
  f.failures.clear();
  await worker.retryCombination(root.id, view.task.revision, 'call', operator);
  await worker.work(true);
  const held = await server.detail(root.id);
  assert.equal(held.coordination?.next, 'api', JSON.stringify(held.coordination));
  assert.equal(f.requests.filter((j) => j.checks?.[0]?.[1] === 'api/check.js').length, 1);
  for (const target of ['api', 'web']) {
    const item = held.coordination!.targets.find((row) => row.target === target)!;
    f.merged.add(target);
    const child = await server.get(item.id);
    await server.act(item.id, { kind: 'reconcile', revision: child.revision }, visitor);
    await worker.work(true);
    const parent = await server.detail(root.id);
    assert.equal(parent.task.state, target === 'api' ? 'coordinating' : 'delivered');
    assert.equal(parent.coordination?.merged, f.merged.size);
  }
  assert.deepEqual(f.sent, ['api', 'web']);
});
test('failed intake creates no partial records and a single target takes the old path', async (t) => {
  const { open } = await fixture(t);
  const service = await open();
  await assert.rejects(
    service.startBundle(
      { ...request, targets: [...request.targets, { target: 'bad', role: 'reference' }] },
      'missing',
      visitor,
    ),
  );
  await assert.rejects(
    service.startBundle(
      { ...request, targets: [request.targets[1]!, { target: 'web', role: 'change', environment: 'missing' }] },
      'wrong',
      visitor,
    ),
  );
  assert.deepEqual(await service.rows(10), []);
  const solo = await service.startBundle({ ...request, targets: [request.targets[1]!] }, 'single', visitor);
  assert.equal(solo.input.mode, 'plan');
  assert.equal(solo.bundle, undefined);
  assert.equal(solo.member, undefined);
});
test('the shared runtime loads local checkouts and steady-state discovery watches members hidden from the task list', async (t) => {
  const f = await fixture(t, true);
  const server = await f.open();
  const { id } = await server.startBundle(request, 'shared', visitor);
  const store = await openStore({ driver: 'sqlite', directory: f.paths.state });
  t.after(() => store.close());
  let now = 100;
  const rounds = createRounds(
    { tasks: openTasks(store), store },
    async () => {},
    false,
    () => now,
  );
  const signal = new AbortController().signal;
  assert.equal(await rounds.next(true, signal), undefined);
  await server.work(true);
  const plan = await server.get(id);
  assert.equal(plan.state, 'proposal', JSON.stringify((await server.detail(id)).coordination));
  await server.approveBundle(id, { brief, revision: plan.revision, order: ['api', 'web'] }, operator);
  await server.work(true);
  const view = (await server.detail(id)).coordination!;
  assert.equal(view.verified, true, JSON.stringify(view));
  const pair = f.requests.find((job) => job.checks?.[0]?.[1] === 'web/client.js');
  assert.deepEqual(Object.keys(pair?.workspace?.delta ?? {}).sort(), [
    'api/src/stock.txt',
    'web/src/stock.txt',
  ]);
  assert.deepEqual(pair?.files, {});
  assert.equal((await store.revisions(10)).length, 1);
  const expected = view.targets.filter((item) => item.role === 'change').map((item) => item.id);
  for (let i = 0; i < 2; i++) {
    now += 20000;
    const next = await rounds.next(true, signal);
    assert.ok(next && expected.includes(next));
    await rounds.look(next, signal);
    expected.splice(expected.indexOf(next), 1);
  }
  assert.deepEqual(expected, []);
  await server.act(id, { kind: 'cancel', revision: (await server.get(id)).revision }, operator);
  await server.work(true);
  assert.equal((await server.get(id)).state, 'canceled');
  for (const row of view.targets) {
    const detail = await server.detail(row.id);
    if (row.url) assert.equal(detail.task.published_url, row.url);
    assert.deepEqual(detail.actions, []);
  }
});
test('canceling a group before execution fences every worker without starting a change', async (t) => {
  const f = await fixture(t);
  const server = await f.open();
  const root = await server.startBundle(request, 'stop', visitor);
  await server.act(root.id, { kind: 'cancel', revision: root.revision }, visitor);
  await server.work(true);
  assert.equal((await server.get(root.id)).state, 'canceled');
  for (const member of root.bundle!.members) assert.equal((await server.get(member.id)).state, 'canceled');
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.sent, []);
});

test('stopping a reference after release prevents another model call until it is shared again', async (t) => {
  const f = await fixture(t);
  const s = await f.open(),
    { id } = await s.startBundle(request, 'hold', visitor);
  await s.work(true);
  const plan = await s.get(id);
  await s.approveBundle(id, { brief, revision: plan.revision, order: ['api', 'web'] }, operator);
  await s.step(id);
  const { targets } = (await s.detail(id)).coordination!;
  const api = targets.find((t) => t.target === 'api')!;
  assert.equal(api.state, 'queued');
  const spec = await s.get(targets.find((t) => t.target === 'spec')!.id);
  const ref = spec.outputs!.find((o) => o.kind === 'research')!.ref;
  const before = f.requests.length;
  const closed = await s.sharing(ref, spec.revision, 'stop', visitor);
  await s.work(true);
  assert.equal(f.requests.length, before);
  assert.equal((await s.get(api.id)).state, 'blocked');
  assert.deepEqual(f.sent, []);
  await s.sharing(ref, closed.revision, 'resume', visitor);
  await s.act(api.id, { kind: 'retry', revision: (await s.get(api.id)).revision }, operator);
  await s.work(true);
  assert.deepEqual(f.sent, ['api', 'web'], JSON.stringify((await s.detail(id)).coordination));
});

test('a parent cancellation stops every member even when a test environment fails removal', async (t) => {
  const f = await fixture(t, true);
  const s = await f.open(),
    { id } = await s.startBundle(request, 'retire', visitor);
  await s.work(true);
  const plan = await s.get(id);
  const remove = f.worker.backend.remove.bind(f.worker.backend);
  let refused = true;
  f.worker.backend.remove = async (spec, signal) => {
    if (refused && f.requests.some((job) => job.id === spec.id && job.checks?.[0]?.[1] === 'web/client.js'))
      throw new Error('simulated interruption');
    await remove(spec, signal);
  };
  await s.approveBundle(id, { brief, revision: plan.revision, order: ['api', 'web'] }, operator);
  await s.work(true);
  const stopped = await s.get(id);
  assert.equal(stopped.state, 'blocked', JSON.stringify(stopped.bundle?.results));
  assert.ok(stopped.bundle?.pending?.result);
  refused = false;
  const canceled = await s.act(id, { kind: 'cancel', revision: stopped.revision }, operator);
  for (const m of canceled.bundle!.members) assert.equal((await s.get(m.id)).group_stopped, true);
  await s.work(true);
  assert.equal((await s.get(id)).state, 'canceled');
  assert.deepEqual(f.sent, ['api', 'web']);
});

test('one withdrawn environment leaves the independent branch available for work', async (t) => {
  const f = await fixture(t);
  const s = await f.open();
  const { id } = await s.startBundle(
    { ...request, targets: request.targets.map((t) => ({ ...t, after: undefined })) },
    'unrelated',
    visitor,
  );
  await s.work(true);
  const plan = await s.get(id);
  await s.approveBundle(id, { brief, revision: plan.revision, order: ['api', 'web'] }, operator);
  const access = f.config.git_access!;
  const previous = access.repositories;
  access.repositories = previous?.filter((repo) => !repo.includes('/web.'));
  await s.step(id);
  const items = (await s.detail(id)).coordination!.targets;
  assert.equal(items.find((i) => i.target === 'web')!.state, 'proposal');
  assert.equal(items.find((i) => i.target === 'api')!.state, 'queued');
  access.repositories = previous;
  await s.work(true);
  assert.deepEqual(f.sent.sort(), ['api', 'web']);
});

test('cancel retires the shared planning workspace even between attempts', async (t) => {
  const f = await fixture(t, true);
  const s = await f.open(),
    root = await s.startBundle(request, 'workspace', visitor);
  const store = await openStore({ driver: 'sqlite', directory: f.paths.state });
  t.after(() => store.close());
  const idle = await store.get(root.id);
  const spec = {
    id: '1'.repeat(32),
    runtime: '2'.repeat(32),
    instance: '2'.repeat(32),
    image: 'worker:test',
    stage: 'plan' as const,
    ttl_seconds: 90,
  };
  const body = {
    ...idle.body,
    state: 'queued' as const,
    workspace: { spec, loaded: true, expires: Date.now() + 60000 },
  };
  const staged = await store.save(
    { ...idle, state: 'queued', body },
    { kind: 'workspace', detail: 'Waiting to retry' },
  );
  const canceled = await s.act(root.id, { kind: 'cancel', revision: staged.revision }, visitor);
  assert.equal(canceled.active?.spec.runtime, spec.runtime);
  assert.equal(canceled.after, 'coordinating');
  await s.work(true);
  const done = await s.get(root.id);
  assert.equal(done.state, 'canceled');
  assert.equal(done.workspace, undefined);
  assert.deepEqual(f.sent, []);
});

test('one Jira selection owns the group and only reports both links after the last merge', async (t) => {
  const f = await fixture(t);
  const posts: string[] = [];
  const ticket = {
    id: '123',
    key: 'SHOP-7',
    url: 'https://tracker.example.test/browse/SHOP-7',
    author: 'author',
    title: '在庫の受付と表示',
    request: 'ゼロ表示を保つ',
    criteria: [criterion],
    updated: 300,
  };
  const s = await f.open({
    read: async () => structuredClone(ticket),
    search: async () => [],
    actor: async () => 'reporter',
    post: async (_site, id, message) => {
      assert.equal(id, ticket.id);
      posts.push(message);
    },
    find: async (_site, id, message) => (id === ticket.id && posts.includes(message) ? '456' : undefined),
  });
  const input = { site: 'tickets', project: 'stock', ticket: ticket.key, report: true };
  const pending = await s.importTicket(input, visitor);
  assert.ok('choice' in pending);
  const req = { ...request, ticket: pending.choice.receipt };
  ticket.criteria = ['another condition'];
  await assert.rejects(s.startBundle(req, 'jira', operator), { code: 'conflict' });
  ticket.criteria = [criterion];
  const root = await s.startBundle(req, 'jira', operator);
  assert.equal(root.input.title, ticket.title);
  assert.equal(root.created_by?.id, visitor.id);
  for (const item of root.bundle!.members) {
    const child = await s.get(item.id);
    assert.equal(child.member?.ticket_key, ticket.key);
    assert.equal(child.origin?.ticket?.report, undefined);
  }
  assert.equal((await s.startBundle(req, 'duplicate', visitor)).id, root.id);
  await assert.rejects(s.startBundle({ ...req, targets: req.targets.slice(0, 2) }, 'other', visitor), {
    code: 'conflict',
  });
  await s.work(true);
  const plan = await s.get(root.id);
  assert.equal(plan.state, 'proposal', plan.bundle?.issue);
  await s.approveBundle(root.id, { brief, revision: plan.revision, order: ['api', 'web'] }, operator);
  await s.work(true);
  for (const name of ['api', 'web']) {
    const item = (await s.detail(root.id)).coordination!.targets.find((t) => t.target === name)!;
    assert.equal(posts.length, 0);
    f.merged.add(name);
    await s.act(item.id, { kind: 'reconcile', revision: item.revision }, operator);
    await s.work(true);
    await s.poll();
  }
  await s.poll();
  assert.equal(posts.length, 1);
  for (const target of ['api', 'web'])
    assert.ok(posts[0]!.includes('https://github.com/example/' + target + '/pull/1'));
  const delivered = await s.get(root.id);
  assert.equal(delivered.jira_report?.status, 'sent');
  // Follow one UI defect back to the checks for that member, without reopening either pull or posting again.
  const audit = await s.audit(root.id);
  assert.ok(audit?.current);
  assert.deepEqual(audit.scan?.findings, []);
  const target = root.bundle!.members.find((m) => m.target === 'web')!;
  const check = audit.scan?.evidence.find((e) => e.task === target.id && e.ref?.startsWith('check-'));
  assert.ok(check?.ref);
  await s.assess(
    root.id,
    {
      kind: 'report',
      task: target.id,
      ref: check.ref,
      note: '一覧で端数が見えない',
      delivery: audit.delivery.revision,
      revision: audit.revision,
    },
    visitor,
  );
  await s.work(true);
  await s.poll();
  const checked = await s.audit(root.id);
  assert.equal(checked?.advice?.state, 'received', JSON.stringify(checked?.advice));
  assert.equal(checked.reports?.at(-1)?.task, target.id);
  assert.equal(await s.audit(target.id), undefined);
  assert.equal(posts.length, 1);
  assert.deepEqual(await s.get(root.id), delivered);
  ticket.id = '124';
  ticket.key = 'SHOP-8';
  ticket.url = 'https://tracker.example.test/browse/SHOP-8';
  const next = await s.importTicket({ ...input, ticket: ticket.key }, visitor);
  assert.ok('choice' in next);
  const solo = await s.startBundle(
    { ...request, ticket: next.choice.receipt, targets: [request.targets[1]!] },
    'solo',
    operator,
  );
  assert.equal(solo.input.environment, 'node');
  assert.equal(solo.origin?.ticket?.key, ticket.key);
  assert.equal(solo.member, undefined);
  assert.equal(solo.bundle, undefined);
});

for (const result of ['published', 'absent', 'damaged parent'] as const)
  test('a lost publication only permits a lookup during cancellation: ' + result, async (t) => {
    let elapsed = 0;
    const f = await fixture(t);
    let lookups = 0,
      writes = 0;
    f.github.publish = async () => {
      writes++;
      throw new Error('lost reply');
    };
    f.github.findPullRequest = async ({ task }) => {
      lookups++;
      return result === 'absent' ? undefined : 'https://github.com/' + task.github + '/pull/7';
    };
    const s = await f.open(undefined, () => Date.now() + elapsed),
      root = await s.startBundle(request, 'uncertain', visitor);
    await s.work(true);
    await s.approveBundle(
      root.id,
      { brief, revision: (await s.get(root.id)).revision, order: ['api', 'web'] },
      operator,
    );
    await s.work(true);
    const { task, coordination } = await s.detail(root.id);
    const item = coordination!.targets.find((t) => t.target === 'api')!;
    assert.equal(item.state, 'publishing');
    assert.equal(writes, 1);
    await s.act(root.id, { kind: 'cancel', revision: task.revision }, operator);
    const look = async () =>
      s.act(item.id, { kind: 'reconcile', revision: (await s.get(item.id)).revision }, visitor);
    if (result === 'absent') {
      await assert.rejects(look(), { code: 'external', message: /10 分以上/ });
      assert.equal((await s.get(item.id)).state, 'publishing');
      elapsed = 600_000;
      await assert.rejects(look(), { code: 'external', message: /照合だけ/ });
      assert.equal((await s.get(item.id)).state, 'ready');
    } else {
      if (result === 'damaged parent') damage(f.paths.state, root.id);
      const issued = await look();
      assert.equal(issued.state, 'published', JSON.stringify(issued.problem));
    }
    if (result !== 'damaged parent') {
      await s.work(true);
      assert.equal((await s.get(root.id)).state, 'canceled');
    }
    assert.equal(lookups, result === 'absent' ? 2 : 1);
    assert.equal(writes, 1);
  });

function damage(state: string, id: string) {
  const db = new DatabaseSync(join(state, 'sacty-v2.db'));
  try {
    db.prepare("UPDATE tasks SET body='{' WHERE id=?").run(id);
  } finally {
    db.close();
  }
}

test('a damaged parent blocks its members while unrelated work still reaches a proposal', async (t) => {
  const f = await fixture(t);
  const s = await f.open();
  const root = await s.startBundle(request, 'broken', visitor);
  const solo = await s.startBundle(
    { ...request, title: '別の在庫管理', targets: [request.targets[1]!] },
    'unrelated',
    operator,
  );
  damage(f.paths.state, root.id);
  await assert.rejects(s.work(true), (err) => err instanceof DamagedTaskError && err.task.id === root.id);
  assert.equal((await s.get(solo.id)).state, 'proposal');
  assert.ok(f.requests.some((r) => r.stage === 'plan'));
  assert.deepEqual([...new Set(f.requests.map((r) => r.input.title))], [solo.input.title]);
  assert.deepEqual(f.sent, []);
});
