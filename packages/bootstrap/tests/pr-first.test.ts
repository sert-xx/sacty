import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import type { Ports } from '@sacty/application/ports';
import type { Task } from '@sacty/contracts/task';
import { headBranch } from '@sacty/integrations/github';

import type { OpenedService } from '../src/start.js';
import {
  advance,
  connectedSettings,
  createPlace,
  createWorker,
  input,
  openWith,
  storeAsBefore,
  visitor,
  workerSettings,
} from './worker-support.js';

type GitHub = Ports['github'];
type Look = Awaited<ReturnType<NonNullable<GitHub['inspectPullRequest']>>>;

/** The head of a pull request after so many commits of its task. */
const headOf = (commits: number): string => String(commits).repeat(40);
const issued = headOf(1);
const foreign = 'b'.repeat(40);
/** A drain that never becomes idle has to fail instead of keeping the test run open. */
const limit = { timeout: 60_000 };

interface Remote {
  github: GitHub;
  /** The branch and the content of every call that could create or revise a draft. */
  sent: [string, string][];
  /** What people have made of each pull request, by its address. It is a draft unless they say otherwise. */
  pulls: Map<string, { head: string; status: Exclude<Look['status'], 'changed'>; draft?: boolean }>;
  /** The connection is lost after GitHub has carried out the call. */
  lost?: 'publish' | 'look';
  /** The task that GitHub refuses for certain. */
  refused?: string;
  /** Runs once the draft exists, before the caller learns of it. */
  interrupt?: () => Promise<void>;
}

/**
 * GitHub with one draft for each branch. A repeated publication finds its commit, and
 * a revision adds one to the open draft, if that still ends with the commit it follows.
 */
function createRemote(): Remote {
  const urls = new Map<string, string>();
  /** The commits of the task by address: the published parent, the whole change and its author. */
  const commits = new Map<string, unknown[][]>();
  const remote: Remote = {
    sent: [],
    pulls: new Map(),
    github: {
      issue: async () => assert.fail('no issue was given'),
      publish: async ({ task, version: { patch }, author }) => {
        assert.equal(task.state, 'publishing', 'the intention is stored first');
        const branch = headBranch({ id: task.id, issue: 0 });
        remote.sent.push([branch, patch]);
        if (task.id === remote.refused) throw Object.assign(new Error('synthetic'), { code: 'refused' });
        const url = urls.get(branch) ?? `https://github.com/example/shop/pull/${urls.size + 1}`;
        const made = commits.get(url) ?? [];
        const commit = [task.pr_previous, patch, author];
        if (!isDeepStrictEqual(made.at(-1), commit)) {
          const pull = remote.pulls.get(url);
          const writable = pull === undefined || (pull.status === 'open' && pull.draft !== false);
          if (pull?.head !== task.pr_previous || !writable) {
            const overtaken = pull?.status === 'merged' && pull.head === task.pr_previous;
            throw Object.assign(new Error('synthetic'), { code: overtaken ? 'previous_merged' : 'changed' });
          }
          urls.set(branch, url);
          commits.set(url, [...made, commit]);
          remote.pulls.set(url, { head: headOf(made.length + 1), status: 'open' });
        }
        await remote.interrupt?.();
        if (remote.lost === 'publish') throw new Error('synthetic');
        return url;
      },
      inspectPullRequest: async ({ task, version: { patch }, author }, url) => {
        if (remote.lost === 'look') throw new Error('synthetic');
        // The adapter compares the commit with all of them. With another author, every one would be `changed`.
        assert.deepEqual([task.pr_previous, patch, author], commits.get(url)?.at(-1));
        const pull = remote.pulls.get(url) ?? assert.fail(`${url} was never published`);
        const { head, status, draft = true } = pull;
        // Like the adapter, it can only miss another commit if the caller leaves out the published one.
        const intact = task.pr_head === undefined || task.pr_head === head;
        return {
          head,
          status: intact ? status : 'changed',
          draft,
          ...(!intact && status === 'merged' && { foreign_merge: true as const }),
        };
      },
    },
  };
  return remote;
}

/** Nobody can approve the change here, whatever a screen still shows. */
async function assertNoApproval({ service }: OpenedService, id: string): Promise<void> {
  const { task, actions } = await service.detail(id);
  assert.equal(actions.includes('accept'), false, task.state);
  const { revision } = task;
  await assert.rejects(service.act(id, { kind: 'accept', revision }, visitor), { code: 'action' });
  assert.deepEqual(await service.get(id), task);
}

const reconcile = ({ service }: OpenedService, { id, revision }: Task): Promise<Task> =>
  service.act(id, { kind: 'reconcile', revision }, visitor);

const revise = ({ service }: OpenedService, { id, revision }: Task, note: string): Promise<Task> =>
  service.act(id, { kind: 'revise', revision, note }, visitor);

/** A request whose first version is on GitHub, as a person sees it before the first direction. */
async function openDraft(t: TestContext) {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github: remote.github });
  const opened = await open();
  t.after(opened.close);
  const { id } = await opened.service.create(input, 'first', visitor);
  await opened.service.work(true, t.signal);
  const task = await opened.service.get(id);
  const { published_url: url = '' } = task;
  assert.deepEqual([task.state, task.pr_status, task.pr_head], ['published', 'open', issued]);
  return { worker, remote, open, opened, task, url };
}

test('a repository on GitHub gets one draft, and its change is never approved here', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github: remote.github });
  const opened = await open();
  t.after(opened.close);
  const { service } = opened;
  const { id, pr_first: fixed } = await service.create(input, 'first', visitor);
  assert.equal(fixed, true);

  const ready = await advance(open, id);
  assert.equal(ready.state, 'ready', ready.problem?.message);
  assert.equal(remote.sent.length, 0);
  await assertNoApproval(opened, id);

  await service.work(true, t.signal);
  const { task, history } = await service.detail(id);
  assert.equal(task.state, 'published', task.problem?.message);
  assert.deepEqual([task.published_url, task.pr_head], ['https://github.com/example/shop/pull/1', issued]);
  assert.notEqual(task.pr_status, 'merged');
  assert.deepEqual(task.candidate, ready.candidate);
  await assertNoApproval(opened, id);
  // Nobody has asked for the publication, so it must not be attributed to a person.
  assert.deepEqual(task.acts ?? [], []);
  assert.equal(
    history.some(({ kind }) => kind === 'accept'),
    false,
  );

  await service.work(true, t.signal);
  assert.equal(remote.sent.length, 1);
});

test('without a repository on GitHub, a person approves the change and gets a patch', limit, async (t) => {
  const { paths } = await createPlace(t, workerSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const { service, close } = await openWith(paths, worker.backend, { github: remote.github });
  t.after(close);
  const { id } = await service.create(input, 'first', visitor);
  await service.work(true, t.signal);
  const { task: ready, actions } = await service.detail(id);
  assert.deepEqual([ready.state, 'pr_first' in ready], ['ready', false], ready.problem?.message);
  assert.deepEqual([actions.includes('accept'), actions.includes('publish')], [true, false]);

  const { state, revision } = await service.act(id, { kind: 'accept', revision: ready.revision }, visitor);
  assert.equal(state, 'approved');
  await assert.rejects(service.act(id, { kind: 'publish', revision }, visitor), { code: 'action' });
  await service.work(true, t.signal);
  assert.equal(remote.sent.length, 0);
  assert.match(await service.patch(id, true), /^\+0$/m);
});

test('a request that was stored before the drafts still gets its approval here', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github: remote.github });
  const before = await open();
  t.after(before.close);
  const { id } = await before.service.create(input, 'first', visitor);
  await before.close();
  await storeAsBefore(paths, id);

  const { service, close } = await open();
  t.after(close);
  await service.work(true, t.signal);
  const { task: ready, actions } = await service.detail(id);
  assert.deepEqual([ready.state, 'pr_first' in ready], ['ready', false], ready.problem?.message);
  assert.deepEqual([actions.includes('accept'), actions.includes('publish')], [true, false]);

  const approved = await service.act(id, { kind: 'accept', revision: ready.revision }, visitor);
  await service.work(true, t.signal);
  assert.deepEqual([approved.state, remote.sent.length], ['approved', 0]);
  // Only a person publishes it, and its merge is not followed.
  const published = await service.act(id, { kind: 'publish', revision: approved.revision }, visitor);
  assert.deepEqual([published.state, 'pr_first' in published], ['published', false]);
  assert.equal(remote.sent.length, 1);
  assert.deepEqual((await service.detail(id)).actions, []);
});

test('a repository that is named later never turns an accepted request into a draft', limit, async (t) => {
  const { paths } = await createPlace(t, workerSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github: remote.github });
  const before = await open();
  t.after(before.close);
  const { id } = await before.service.create(input, 'first', visitor);
  await before.close();

  await writeFile(paths.config, connectedSettings);
  const { service, close } = await open();
  t.after(close);
  await service.work(true, t.signal);
  // It was accepted for another place, so it does not go on there either.
  const task = await service.get(id);
  assert.deepEqual([task.state, task.problem?.code, 'pr_first' in task], ['blocked', 'revoked', false]);
  assert.equal((await service.create(input, 'second', visitor)).pr_first, true);
  assert.equal(remote.sent.length, 0);
});

test('a repository that the settings no longer name gets no draft', limit, async (t) => {
  const moved = connectedSettings.replace('example/shop', 'example/other');
  for (const settings of [workerSettings, moved]) {
    const { paths } = await createPlace(t, connectedSettings);
    const worker = createWorker();
    worker.stock = '0\n';
    const remote = createRemote();
    const open = (): Promise<OpenedService> => openWith(paths, worker.backend, { github: remote.github });
    const before = await open();
    t.after(before.close);
    const { id } = await before.service.create(input, 'first', visitor);
    assert.equal((await advance(open, id)).state, 'ready');
    await before.close();

    await writeFile(paths.config, settings);
    const again = await open();
    t.after(again.close);
    await again.service.work(true, t.signal);
    const { pr_first: fixed, problem, published_url: url, revision, state } = await again.service.get(id);
    assert.deepEqual([state, problem?.code, fixed, url], ['ready', 'publish', true, undefined]);
    const publish = { kind: 'publish', revision } as const;
    await assert.rejects(again.service.act(id, publish, visitor), { code: 'scope' });
    assert.equal(remote.sent.length, 0);
    await assertNoApproval(again, id);
  }
});

test('a certain refusal is not repeated and does not keep the others from their draft', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const opened = await openWith(paths, worker.backend, { github: remote.github });
  t.after(opened.close);
  const { service } = opened;
  const { id } = await service.create(input, 'first', visitor);
  const other = await service.create(input, 'second', visitor);
  remote.refused = id;
  await service.work(true, t.signal);

  const held = await service.get(id);
  assert.ok(held.state !== 'publishing' && held.state !== 'published', held.state);
  assert.ok(held.problem, 'a person has to learn the reason');
  await assertNoApproval(opened, id);
  assert.equal((await service.get(other.id)).state, 'published');
  const branches = remote.sent.map(([branch]) => branch).sort();
  assert.deepEqual(branches, [id, other.id].map((task) => headBranch({ id: task, issue: 0 })).sort());
});

test('an outcome that got lost is reconciled with the same draft', limit, async (t) => {
  for (const lost of ['publish', 'look'] as const) {
    const { paths } = await createPlace(t, connectedSettings);
    const worker = createWorker();
    worker.stock = '0\n';
    const remote = createRemote();
    const opened = await openWith(paths, worker.backend, { github: remote.github });
    t.after(opened.close);
    const { service } = opened;
    const { id } = await service.create(input, 'first', visitor);
    remote.lost = lost;
    await service.work(true, t.signal);

    const { task: left, actions } = await service.detail(id);
    if (lost === 'publish') {
      assert.deepEqual([left.state, left.problem?.code], ['publishing', 'publish_unconfirmed']);
    }
    assert.deepEqual([actions.includes('reconcile'), actions.includes('publish')], [true, false], lost);
    assert.notEqual(left.pr_status, 'merged');
    await assertNoApproval(opened, id);

    remote.lost = undefined;
    const published = await reconcile(opened, left);
    assert.deepEqual([published.state, published.problem], ['published', undefined], lost);
    assert.deepEqual([published.published_url, published.pr_head], [[...remote.pulls.keys()][0], issued]);
    assert.equal(remote.pulls.size, 1);
    // The adapter finds the draft by its branch and compares the content.
    for (const call of remote.sent) assert.deepEqual(call, remote.sent[0]);
  }
});

test('a publication that a restart has interrupted waits for its deadline', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  let time = Date.now();
  const open = (): Promise<OpenedService> =>
    openWith(paths, worker.backend, { github: remote.github, now: () => time });
  const first = await open();
  t.after(first.close);
  const { id } = await first.service.create(input, 'first', visitor);
  // The draft exists, but this process ends before it can store any outcome.
  remote.interrupt = first.close;
  await assert.rejects(first.service.work(true, t.signal));
  remote.interrupt = undefined;

  const again = await open();
  t.after(again.close);
  await again.service.work(true, t.signal);
  const left = await again.service.get(id);
  assert.deepEqual([left.state, remote.sent.length], ['publishing', 1]);
  await assertNoApproval(again, id);
  time += 179_999;
  await assert.rejects(reconcile(again, left), { code: 'action' });

  time += 1;
  const published = await reconcile(again, left);
  assert.deepEqual([published.state, published.pr_head, remote.pulls.size], ['published', issued, 1]);
  assert.deepEqual(remote.sent[1], remote.sent[0]);
});

test('a published request follows its pull request, and only its own merge counts', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const opened = await openWith(paths, worker.backend, { github: remote.github });
  t.after(opened.close);
  const { service } = opened;
  const cases = [
    [issued, 'closed', 'closed'],
    [foreign, 'open', 'changed'],
    [foreign, 'merged', 'changed'],
    [issued, 'merged', 'merged'],
  ] as const;
  for (const [head, status, expected] of cases) {
    const name = `${head[0]} ${status}`;
    const { id } = await service.create(input, name, visitor);
    await service.work(true, t.signal);
    const calls = remote.sent.length;
    const open = await reconcile(opened, await service.get(id));
    assert.deepEqual([open.state, open.pr_status], ['published', 'open'], open.problem?.message);

    const { published_url: url = '' } = open;
    remote.pulls.set(url, { head, status });
    const seen = await reconcile(opened, open);
    assert.deepEqual([seen.state, seen.pr_status], ['published', expected], name);
    if (head === foreign && status === 'merged') {
      assert.equal(seen.foreign_merge, foreign);
      await service.work(true, t.signal);
      const audit = await service.audit(id);
      assert.equal(audit?.delivery.head, foreign);
      assert.ok(audit.scan?.findings.some((f) => f.code === 'changed'));
      assert.equal((await service.get(id)).pr_status, 'changed');
    }
    // The commit stays the published one, so that a later look still compares with it.
    assert.deepEqual([seen.published_url, seen.pr_head], [url, issued], name);
    assert.equal(remote.sent.length, calls, 'a look never publishes');
    await assertNoApproval(opened, id);
  }
});

test('a look that fails changes nothing about the last known status', limit, async (t) => {
  const { paths } = await createPlace(t, connectedSettings);
  const worker = createWorker();
  worker.stock = '0\n';
  const remote = createRemote();
  const opened = await openWith(paths, worker.backend, { github: remote.github });
  t.after(opened.close);
  const { service } = opened;
  const { id } = await service.create(input, 'first', visitor);
  await service.work(true, t.signal);
  const open = await reconcile(opened, await service.get(id));
  assert.equal(open.pr_status, 'open');

  remote.pulls.set(open.published_url ?? '', { head: issued, status: 'merged' });
  remote.lost = 'look';
  await assert.rejects(reconcile(opened, open));
  const unknown = await service.get(id);
  assert.deepEqual([unknown.state, unknown.pr_status], ['published', 'open']);

  remote.lost = undefined;
  assert.equal((await reconcile(opened, unknown)).pr_status, 'merged');
});

test('every direction continues the same pull request until the last version is merged', limit, async (t) => {
  const { worker, remote, open, opened, task: first, url } = await openDraft(t);
  const { service } = opened;
  const { id } = first;
  let shown = first;
  for (const [index, stock] of ['なし\n', '在庫なし\n'].entries()) {
    worker.stock = stock;
    const { pr_head: parent, candidate: before } = shown;
    const asked = await revise(opened, shown, `在庫がないことを「${stock.trim()}」と表示してください`);
    assert.deepEqual([asked.state, asked.published_url, asked.pr_previous], ['queued', url, parent]);
    // Nothing has been published for the next version yet.
    assert.deepEqual([asked.pr_head, asked.pr_status], [undefined, undefined]);

    const ready = await advance(open, id);
    assert.equal(ready.state, 'ready', ready.problem?.message);
    assert.notEqual(ready.candidate?.digest, before?.digest);
    assert.equal(remote.sent.length, index + 1, 'only a verified version is published');
    await assertNoApproval(opened, id);

    await service.work(true, t.signal);
    shown = await service.get(id);
    assert.deepEqual([shown.state, shown.pr_status], ['published', 'open'], shown.problem?.message);
    assert.deepEqual([shown.published_url, shown.pr_previous], [url, parent]);
    assert.equal(shown.pr_head, headOf(index + 2));
    assert.deepEqual(shown.candidate, ready.candidate);
    await assertNoApproval(opened, id);
  }

  // Every version is sent as the whole change since the base, and to the same branch.
  assert.deepEqual(
    remote.sent.map(([, patch]) => patch.match(/^[-+](?![-+]).*$/gm)),
    [
      ['-5', '+0'],
      ['-5', '+なし'],
      ['-5', '+在庫なし'],
    ],
  );
  assert.equal(new Set(remote.sent.map(([branch]) => branch)).size, 1);
  const last = { head: headOf(3), status: 'open' } as const;
  assert.deepEqual([...remote.pulls], [[url, last]]);

  // Only the merge of the last version approves it.
  remote.pulls.set(url, { ...last, head: issued, status: 'merged' });
  shown = await reconcile(opened, shown);
  assert.deepEqual([shown.state, shown.pr_status, shown.pr_head], ['published', 'changed', headOf(3)]);
  remote.pulls.set(url, { ...last, status: 'merged' });
  const merged = await reconcile(opened, shown);
  assert.deepEqual([merged.state, merged.pr_status, merged.pr_head], ['published', 'merged', headOf(3)]);

  const { actions, history } = await service.detail(id);
  assert.deepEqual(actions, []);
  await assert.rejects(revise(opened, merged, 'もう一度直してください'), { code: 'action' });
  assert.equal(remote.sent.length, 3);
  // The scheduler has published every version, so none of that is attributed to a person.
  assert.deepEqual(
    history.filter(({ by }) => by !== undefined).map(({ kind, by }) => [kind, by?.id]),
    ['revise', 'revise', 'pr_checked', 'merged'].map((kind) => [kind, visitor.id]),
  );
});

/** What people can do to an open draft, and what a look at it then tells. */
const interventions = [
  [{ head: issued, status: 'merged' }, 'merged'],
  [{ head: issued, status: 'closed' }, 'closed'],
  [{ head: foreign, status: 'open' }, 'changed'],
] as const;

test('no revision begins if people have settled or changed the pull request just before', limit, async (t) => {
  for (const [found, expected] of interventions) {
    const { worker, remote, opened, task, url } = await openDraft(t);
    const { service } = opened;
    const { id } = task;
    const stages = [...worker.stages];
    assert.ok((await service.detail(id)).actions.includes('revise'), 'the screen does not show it yet');
    remote.pulls.set(url, found);
    await assert.rejects(revise(opened, task, '在庫がないことを文字で表示してください'), { code: 'action' });
    assert.deepEqual(await service.get(id), task, expected);

    // The merge still counts for the version that a person has merged.
    const seen = await reconcile(opened, task);
    assert.deepEqual([seen.state, seen.pr_status, seen.pr_head], ['published', expected, issued]);
    assert.deepEqual(seen.candidate, task.candidate, expected);
    assert.equal((await service.detail(id)).actions.includes('revise'), false, expected);
    await service.work(true, t.signal);
    assert.deepEqual(worker.stages, stages, expected);
    assert.deepEqual([...remote.pulls], [[url, found]], expected);
  }
});

/** Somebody has marked the draft as ready. It still has the published version. */
const undrafted = { head: issued, status: 'open', draft: false } as const;

test('no revision begins while the pull request is no draft, and its merge still counts', limit, async (t) => {
  const { worker, remote, opened, task, url } = await openDraft(t);
  const { service } = opened;
  const stages = [...worker.stages];
  const note = '在庫がないことを文字で表示してください';
  remote.pulls.set(url, undrafted);
  await assert.rejects(revise(opened, task, note), { code: 'action', message: /下書きに戻して/ });
  assert.deepEqual(await reconcile(opened, task), task);
  await service.work(true, t.signal);
  assert.deepEqual(await service.get(task.id), task);
  assert.deepEqual([worker.stages, remote.sent.length], [stages, 1]);

  remote.pulls.set(url, { ...undrafted, draft: true });
  worker.stock = 'なし\n';
  await revise(opened, task, note);
  await service.work(true, t.signal);
  const updated = await service.get(task.id);
  assert.deepEqual([updated.state, updated.pr_head], ['published', headOf(2)], updated.problem?.message);

  // The merge counts although the pull request is no draft any more.
  remote.pulls.set(url, { head: headOf(2), status: 'merged', draft: false });
  assert.equal((await reconcile(opened, updated)).pr_status, 'merged');
});

test('a revision never replaces what people did to the pull request in the meantime', limit, async (t) => {
  for (const [found, name] of [...interventions, [undrafted, 'ready'] as const]) {
    const { worker, remote, opened, task, url } = await openDraft(t);
    const { service } = opened;
    worker.stock = 'なし\n';
    await revise(opened, task, '在庫がないことを文字で表示してください');
    remote.pulls.set(url, found);
    await service.work(true, t.signal);

    const left = await service.get(task.id);
    const code = name === 'merged' ? 'previous_merged' : 'publish';
    assert.deepEqual([left.state, left.problem?.code], ['ready', code], name);
    assert.notEqual(left.candidate?.digest, task.candidate?.digest, name);
    // GitHub does not have the revised version, so the task must not tell anything else.
    assert.deepEqual([left.pr_head, left.pr_status], [undefined, undefined], name);
    assert.deepEqual([left.published_url, left.pr_previous], [url, issued], name);
    assert.deepEqual([...remote.pulls], [[url, found]], name);
    await assertNoApproval(opened, task.id);

    await service.work(true, t.signal);
    assert.equal(remote.sent.length, 2, 'only a person repeats it');
  }
});

test('after the merge of the version before, a revision only remains as a patch', limit, async (t) => {
  const { worker, remote, opened, task, url } = await openDraft(t);
  const { service } = opened;
  worker.stock = 'なし\n';
  await revise(opened, task, '在庫がないことを文字で表示してください');
  remote.pulls.set(url, { head: issued, status: 'merged' });
  await service.work(true, t.signal);

  const { task: left, actions, history } = await service.detail(task.id);
  assert.deepEqual([left.state, left.problem?.code, actions], ['ready', 'previous_merged', ['cancel']]);
  assert.equal(
    history.some(({ kind }) => kind === 'merged'),
    false,
  );
  assert.match(await service.patch(task.id, true), /^\+なし$/m);

  // No agent runs for a version that the pull request can never take.
  const stages = [...worker.stages];
  await assert.rejects(revise(opened, left, '単位も表示してください'), { code: 'action' });
  await assert.rejects(reconcile(opened, left), { code: 'action' });
  await service.work(true, t.signal);
  assert.deepEqual(await service.get(task.id), left);
  assert.deepEqual([worker.stages, remote.sent.length], [stages, 2]);
});

test('of two directions for the same version, only one is carried out', limit, async (t) => {
  const { worker, remote, open, opened, task, url } = await openDraft(t);
  const other = await open();
  t.after(other.close);
  worker.stock = 'なし\n';
  const results = await Promise.allSettled([
    revise(opened, task, '在庫がないことを文字で表示してください'),
    revise(other, task, '在庫がないときは空欄にしてください'),
  ]);
  const refused = results.flatMap((result) => (result.status === 'rejected' ? [result.reason.code] : []));
  assert.deepEqual(refused, ['conflict']);

  await opened.service.work(true, t.signal);
  const { task: updated, history } = await opened.service.detail(task.id);
  assert.deepEqual([updated.state, updated.pr_head], ['published', headOf(2)], updated.problem?.message);
  assert.equal(history.filter(({ kind }) => kind === 'revise').length, 1);

  // The other screen still shows the first version, whose state offers the same actions.
  await assert.rejects(revise(other, task, '単位も表示してください'), { code: 'conflict' });
  await assert.rejects(reconcile(other, task), { code: 'conflict' });
  await other.service.work(true, t.signal);
  assert.deepEqual(await other.service.get(task.id), updated);
  assert.deepEqual([...remote.pulls], [[url, { head: headOf(2), status: 'open' }]]);
  assert.equal(remote.sent.length, 2);
});

test('the scheduler and a person publish the same revised version only once', limit, async (t) => {
  const { worker, remote, open, opened, task, url } = await openDraft(t);
  worker.stock = 'なし\n';
  await revise(opened, task, '在庫がないことを文字で表示してください');
  const { id, state, revision, problem } = await advance(open, task.id);
  assert.equal(state, 'ready', problem?.message);

  const other = await open();
  t.after(other.close);
  const [worked, pressed] = await Promise.allSettled([
    opened.service.work(true, t.signal),
    other.service.act(id, { kind: 'publish', revision }, visitor),
  ]);
  assert.equal(worked.status, 'fulfilled');
  // Whoever is slower has to read the task again.
  assert.ok(pressed.status === 'fulfilled' || pressed.reason.code === 'conflict');
  const published = await opened.service.get(id);
  assert.deepEqual([published.state, published.pr_head], ['published', headOf(2)], published.problem?.message);
  assert.deepEqual([published.published_url, published.pr_previous], [url, issued]);
  assert.equal(remote.sent.length, 2);
  assert.equal(remote.pulls.size, 1);
});

test('a revision whose outcome got lost is found again and not committed twice', limit, async (t) => {
  const { worker, remote, opened, task, url } = await openDraft(t);
  const { service } = opened;
  worker.stock = 'なし\n';
  await revise(opened, task, '在庫がないことを文字で表示してください');
  remote.lost = 'publish';
  await service.work(true, t.signal);
  const left = await service.get(task.id);
  assert.deepEqual([left.state, left.problem?.code], ['publishing', 'publish_unconfirmed']);
  assert.deepEqual([left.published_url, left.pr_previous, left.pr_head], [url, issued, undefined]);
  await assertNoApproval(opened, task.id);

  remote.lost = undefined;
  const found = await reconcile(opened, left);
  assert.deepEqual([found.state, found.pr_status, found.problem], ['published', 'open', undefined]);
  assert.deepEqual([found.published_url, found.pr_previous, found.pr_head], [url, issued, headOf(2)]);
  assert.deepEqual([...remote.pulls], [[url, { head: headOf(2), status: 'open' }]]);
  assert.deepEqual(remote.sent[2], remote.sent[1]);
});
