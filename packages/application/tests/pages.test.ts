import assert from 'node:assert/strict';
import test from 'node:test';

import type { Agent, Auth, Config, PageTarget, Project } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { DecisionRecord, Deliverable } from '@sacty/contracts/policy';
import { StoreError, type Object as StoredObject, type PageSlot, type Store } from '@sacty/contracts/store';
import type {
  Artifact,
  Creator,
  Feedback,
  Output,
  PagePreview,
  PageReceipt,
  PageReleaseRequest,
  Pinned,
  PreparedPage,
  Task,
  Trial,
  Version,
} from '@sacty/contracts/task';

import { evidence } from '../src/evidence.js';
import { original } from '../src/history.js';
import { artifactKind, createStudy } from '../src/outputs.js';
import { createPagePublishing } from '../src/pages.js';
import type { Pages, Settings } from '../src/ports.js';
import { openTasks, type NewTask } from '../src/tasks.js';
import { memoryStore, newTask, pinnedSettings, requester, reviewer, type MemoryStore } from './support.js';

const auth: Auth = { mode: 'api-key', secret: 'synthetic-ref' };
const lead: Agent = { provider: 'claude', model: 'synthetic-model' };
const fixed: Pinned = {
  ...pinnedSettings(60),
  roles: { respond: { agent: lead, auth }, decide: { agent: lead, auth } },
};

const target: PageTarget = {
  provider: 'confluence',
  title: 'ご利用案内',
  parent: '42',
  site: 'https://example.atlassian.net',
  space: '7',
  email: 'writer@example.org',
  secret: 'env:SYNTHETIC_TOKEN',
  mock_url: '',
};
const stock: Project = {
  path: '/synthetic',
  branch: 'main',
  checks: [],
  max_files: 0,
  max_lines: 0,
  pages: { guide: target },
};
const nothing = { reason: '', answer: '', evidence: [], assumptions: [], unknowns: [] };
const finding: Deliverable = { ...nothing, answer: '残数は出庫後に減る' };

function guide(intro: string): Deliverable {
  return { ...nothing, page: { title: '下書きの題名', intro, sections: [] } };
}

function failure(code: string, id?: string): Error {
  return Object.assign(new Error('連携先の説明'), { code, id });
}

type SlotStore = MemoryStore & Pick<Store, 'page'>;

/** Adds the slots of the destinations. Like a transaction, one save follows the other. */
function slotStore(): SlotStore {
  const store = memoryStore();
  const slots = new Map<string, PageSlot>();
  let last: Promise<unknown> = Promise.resolve();

  const save: Store['save'] = async (draft, event, objects, page) => {
    const revision = page === undefined ? 0 : (slots.get(page.key)?.revision ?? 0);
    if (page !== undefined && page.revision !== revision) throw new StoreError('conflict');
    const saved = await store.save(draft, event, objects);
    if (page !== undefined) slots.set(page.key, { ...structuredClone(page), revision: revision + 1 });
    return saved;
  };
  return {
    ...store,
    page: async (key) => structuredClone(slots.get(key)),
    save(...change) {
      const saved = last.then(() => save(...change));
      last = saved.catch(() => undefined);
      return saved;
    },
  };
}

interface Delivery extends Pick<Artifact, 'from' | 'trial'> {
  pinned?: Pinned;
  /** What the task holds besides its result, and the originals of that. */
  changes?: Partial<NewTask>;
  objects?: StoredObject[];
}

function resultOf(
  ref: string,
  content: Deliverable,
  { from, trial }: Pick<Artifact, 'from' | 'trial'>,
): { output: Output; object: StoredObject } {
  const text = { title: '案内', request: '', source_text: '原文' };
  const artifact: Artifact = { ...text, ref, base: 'c0ffee', content, from, trial };
  const output = { ref, kind: artifactKind(artifact), digest: digest(artifact), title: '案内' };
  return { output, object: evidence(`artifact/${ref}`, artifact) };
}

function receiptOf(page: PreparedPage): PageReceipt {
  return {
    id: '81',
    version: page.edition,
    url: 'https://example.atlassian.net/81',
    edition: page.edition,
    text_hash: digest(page.document),
    body_hash: 'body',
  };
}

/** Every operation of a test belongs to the same person, unless it names another. */
function pagesFor(deps: Parameters<typeof createPagePublishing>[0], by: Creator = requester) {
  const service = createPagePublishing(deps);
  return {
    ...service,
    publishPage: (id: string, revision: number, name: string, preview: string, signal?: AbortSignal) =>
      service.publishPage(id, revision, name, preview, by, signal),
    reconcilePage: (id: string, revision: number, pageId: string, signal?: AbortSignal) =>
      service.reconcilePage(id, revision, pageId, by, signal),
    releasePage: (id: string, release: PageReleaseRequest, signal?: AbortSignal) =>
      service.releasePage(id, release, by, signal),
  };
}

function createWorld() {
  const store = slotStore();
  const tasks = openTasks(store);
  const writes: PreparedPage[] = [];
  const pages: Pages = {
    destination: ({ parent, title }) => digest([parent, title]),
    pageId: (_target, id) => (/^[1-9][0-9]*$/.test(id) ? id : ''),
    prepare({ provider, parent, title }, text, previous, seed) {
      const document = { ...text, title };
      const page: PreparedPage = {
        action: 'create',
        provider,
        origin: 'https://example.atlassian.net',
        parent,
        document,
        edition: digest([seed, document]).slice(0, 20),
      };
      if (previous === undefined) return page;
      if (previous.text_hash !== digest(document)) return { ...page, action: 'update', previous };
      return { ...page, action: 'verify', edition: previous.edition, previous };
    },
    async apply(_target, page) {
      if (page.action !== 'verify') writes.push(page);
      return receiptOf(page);
    },
    reconcile: async (_target, page) => receiptOf(page),
    confirmUnwritten: async () => ({ changed: false }),
  };
  /** Long after every save of a test. */
  const clock = { time: 1_000_000 };
  const config: Config = {
    version: 1,
    defaults: {
      context: 'base',
      backend: 'local',
      agent: 'author',
      plan_agent: 'lead',
      review_agent: 'reviewer',
      timeout_seconds: 60,
      concurrency: 1,
      max_reworks: 2,
    },
    projects: { stock },
    contexts: { base: {} },
    providers: { claude: { auth } },
    agents: { lead },
    backends: { local: fixed.backend },
  };
  const settings = async (): Promise<Settings> => ({ config, revision: 0 });
  const deps = { tasks, store, pages, settings, now: () => clock.time };

  async function get(id: string): Promise<Task> {
    return (await tasks.get(id)).task;
  }

  async function deliver(
    id: string,
    content: Deliverable,
    { from, trial, pinned = fixed, changes, objects = [] }: Delivery = {},
  ): Promise<Task> {
    const { output, object } = resultOf(`${id}@1`, content, { from, trial });
    const task = newTask({
      id,
      input: { ...newTask().input, from },
      state: 'delivered',
      stage: 'respond',
      pin_digest: digest(pinned),
      outputs: [output],
      ...changes,
    });
    const event = { kind: 'delivered', detail: '' };
    const stored = { event, objects: [evidence('pin', pinned), object, ...objects] };
    return (await tasks.create({ key: id, input_hash: id }, task, stored)).task;
  }

  /** Another person or process changes the task. */
  async function change(id: string, edit: (task: Task) => void, objects: StoredObject[] = []): Promise<void> {
    const stored = await tasks.get(id);
    const next = structuredClone(stored.task);
    edit(next);
    await tasks.save(stored, next, { event: { kind: 'changed', detail: '' }, objects });
  }

  return {
    store,
    pages,
    writes,
    clock,
    config,
    deps,
    service: pagesFor(deps),
    deliver,
    change,
    get,
    /** Delivers another edition, as after a correction. */
    async revise(id: string, content: Deliverable): Promise<void> {
      const { revision, input } = await get(id);
      const { output, object } = resultOf(`${id}@${revision + 1}`, content, { from: input.from });
      await change(id, (task) => task.outputs?.push(output), [object]);
    },
    withdraw: (ref: string) =>
      change(ref.split('@')[0], ({ outputs = [] }) => {
        for (const output of outputs) if (output.ref === ref) output.withdrawn = true;
      }),
    configure(project: Partial<Project>): void {
      config.projects.stock = { ...stock, ...project };
    },
  };
}

type World = ReturnType<typeof createWorld>;

async function publish({ service }: World, id: string, signal?: AbortSignal): Promise<Task> {
  const { revision, preview } = await service.previewPage(id, 'guide');
  return service.publishPage(id, revision, 'guide', preview, signal);
}

/** Leaves a write behind whose result is unknown. */
async function interrupt(world: World, id: string, pageId?: string): Promise<Task> {
  const { apply } = world.pages;
  world.pages.apply = async (_target, page) => {
    world.writes.push(page);
    throw failure('unknown', pageId);
  };
  await assert.rejects(publish(world, id), { code: 'external', message: /再送せず/ });
  world.pages.apply = apply;
  return world.get(id);
}

test('a preview names one registered page and changes nothing', async () => {
  const world = createWorld();
  const task = await world.deliver('a', guide('概要'));
  const preview = await world.service.previewPage('a', 'guide');
  const { action, target: name, ref, revision, document } = preview;
  assert.deepEqual(
    { action, name, ref, revision, title: document.title },
    { action: 'create', name: 'guide', ref: 'a@1', revision: 1, title: target.title },
  );
  assert.doesNotMatch(JSON.stringify(preview), /SYNTHETIC_TOKEN|writer@/);

  for (const unknown of ['other', 'constructor', 'https://elsewhere.example']) {
    await assert.rejects(world.service.previewPage('a', unknown), { code: 'scope' });
  }
  assert.deepEqual(await world.get('a'), task);
  assert.equal(world.writes.length, 0);
});

test('only a delivered page can be published', async () => {
  const world = createWorld();
  await world.deliver('finding', finding);
  await world.deliver('a', guide('概要'));
  await world.change('a', (task) => (task.state = 'canceled'));
  for (const id of ['finding', 'a']) {
    await assert.rejects(world.service.previewPage(id, 'guide'), { code: 'action' });
  }
});

test('a publication writes the confirmed preview once', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  const { preview, edition } = await world.service.previewPage('a', 'guide');
  const done = await world.service.publishPage('a', 1, 'guide', preview);
  assert.equal(done.page_pending, undefined);
  assert.deepEqual(
    done.page_results?.map((result) => [result.target, result.ref, result.id, result.edition]),
    [['guide', 'a@1', '81', edition]],
  );
  assert.deepEqual(
    world.store.events.map(({ kind }) => kind),
    ['delivered', 'page_pending', 'page_verified'],
  );
  assert.deepEqual(
    done.acts,
    [2, 3].map((revision) => ({ revision, by: requester })),
  );

  await assert.rejects(world.service.publishPage('a', 1, 'guide', preview), { code: 'conflict' });
  await assert.rejects(world.service.publishPage('a', done.revision, 'guide', preview), { code: 'conflict' });
  assert.equal(world.writes.length, 1);
});

test('a delivered text is published without the connection of an AI', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  Object.assign(world.config, { providers: {}, agents: {} });
  assert.equal((await publish(world, 'a')).page_results?.length, 1);
});

test('a confirmation is void once anything behind it has changed', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const { preview } = await world.service.previewPage('a', 'guide');
  const attempt = (token: string): Promise<Task> => world.service.publishPage('a', 1, 'guide', token);

  for (const token of ['', `${preview}0`, (await world.service.previewPage('b', 'guide')).preview]) {
    await assert.rejects(attempt(token), { code: 'conflict' });
  }
  const edits: Partial<PageTarget>[] = [
    { title: '別の案内' },
    { parent: '43' },
    { email: 'other@example.org' },
    { secret: 'env:OTHER' },
  ];
  for (const edit of edits) {
    world.configure({ pages: { guide: { ...target, ...edit } } });
    await assert.rejects(attempt(preview), { code: 'conflict' });
  }
  world.configure({});
  assert.equal(world.writes.length, 0);

  // Another task has written the page since.
  await publish(world, 'b');
  await assert.rejects(attempt(preview), { code: 'conflict' });
  assert.equal((await world.service.previewPage('a', 'guide')).action, 'update');
  assert.equal(world.writes.length, 1);
});

test('an unchanged text is only compared with the page', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  const [first] = (await publish(world, 'a')).page_results ?? [];
  const preview = await world.service.previewPage('a', 'guide');
  assert.equal(preview.action, 'verify');
  assert.equal(preview.edition, first?.edition);
  assert.equal((await publish(world, 'a')).page_results?.length, 2);
  assert.equal(world.writes.length, 1);

  const before = await world.get('a');
  world.pages.apply = async () => {
    throw failure('changed');
  };
  await assert.rejects(publish(world, 'a'), { code: 'external', message: '連携先の説明' });
  assert.deepEqual(await world.get('a'), before);
});

test('the destination is claimed before the write', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  let during: Task | undefined;
  let other: unknown;
  world.pages.apply = async (_target, page) => {
    during = await world.get('a');
    other = await world.service.previewPage('b', 'guide').catch((error: unknown) => error);
    return receiptOf(page);
  };
  const { preview, edition } = await world.service.previewPage('a', 'guide');
  await world.service.publishPage('a', 1, 'guide', preview);
  assert.deepEqual(during?.page_pending, { target: 'guide', ref: 'a@1', revision: 1, preview, edition });
  assert.ok(other instanceof Error);
  assert.match(other.message, /未確認の反映/);
});

test('two tasks never create the same page twice', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const confirm = async (id: string): Promise<[string, PagePreview]> => [
    id,
    await world.service.previewPage(id, 'guide'),
  ];
  const confirmed = [await confirm('a'), await confirm('b')];
  const results = await Promise.allSettled(
    confirmed.map(([id, { revision, preview }]) => world.service.publishPage(id, revision, 'guide', preview)),
  );
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.equal(world.writes.length, 1);
});

test('an unknown result blocks every writer until the page has been read back', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const pending = await interrupt(world, 'a');
  assert.ok(pending.page_pending);
  assert.equal(pending.page_pending.id, undefined);
  assert.equal(pending.page_results, undefined);

  // Nothing besides the store survives a restart. Another person takes over.
  const service = pagesFor(world.deps, reviewer);
  const { revision, page_pending } = pending;
  await assert.rejects(service.previewPage('b', 'guide'), { code: 'conflict', message: /未確認の反映/ });
  await assert.rejects(service.previewPage('a', 'guide'), { code: 'action' });
  await assert.rejects(service.publishPage('a', revision, 'guide', page_pending.preview), { code: 'action' });

  await assert.rejects(service.reconcilePage('a', revision - 1, '81'), { code: 'conflict' });
  for (const id of ['', '../81']) {
    await assert.rejects(service.reconcilePage('a', revision, id), { code: 'invalid' });
  }
  const { reconcile } = world.pages;
  world.pages.reconcile = async () => {
    throw failure('changed');
  };
  await assert.rejects(service.reconcilePage('a', revision, '81'), { code: 'external', message: /再送せず/ });
  assert.deepEqual(await world.get('a'), pending);

  world.pages.reconcile = reconcile;
  const done = await service.reconcilePage('a', revision, '81');
  assert.deepEqual(done.acts, [
    { revision: 2, by: requester },
    { revision: 3, by: reviewer },
  ]);
  assert.equal(done.page_pending, undefined);
  assert.equal(done.page_results?.[0]?.edition, page_pending.edition);
  assert.equal(world.writes.length, 1);

  await assert.rejects(service.reconcilePage('a', done.revision, '81'), { code: 'action' });
  const next = await service.previewPage('b', 'guide');
  assert.equal(next.action, 'update');
  assert.equal(next.previous?.edition, page_pending.edition);
});

test('a page known from the interrupted write cannot be replaced by another', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const created = await interrupt(world, 'a', '81');
  assert.equal(created.page_pending?.id, '81');
  await assert.rejects(world.service.reconcilePage('a', created.revision, '82'), { code: 'invalid' });
  await world.service.reconcilePage('a', created.revision, '');

  const updated = await interrupt(world, 'b');
  assert.equal(updated.page_pending?.id, '81');
  const done = await world.service.reconcilePage('b', updated.revision, '');
  assert.equal(done.page_results?.[0]?.id, '81');
});

/** What a person sends after making sure that the pending write never arrived. */
function releaseOf({ revision, page_pending: pending }: Task): PageReleaseRequest {
  assert.ok(pending);
  return { revision, edition: pending.edition, stopped: true, absent: true };
}

test('a confirmed absence frees the destination, but writes and permits nothing', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const held = await interrupt(world, 'a');
  const release = releaseOf(held);
  const released = await world.service.releasePage('a', release);
  assert.equal(released.page_pending, undefined);
  assert.equal(released.page_results, undefined);
  assert.equal(world.writes.length, 1);
  const event = world.store.events.at(-1);
  assert.ok(event);
  assert.equal(event.kind, 'page_released');
  assert.match(
    event.detail,
    new RegExp(`guide の資料版 ${release.edition} の保留を解除.*担当者が.*確認しました$`),
  );

  // The earlier confirmation is spent. Another write needs a new one.
  const token = held.page_pending?.preview ?? '';
  await assert.rejects(world.service.publishPage('a', released.revision, 'guide', token), { code: 'conflict' });
  await assert.rejects(world.service.releasePage('a', release), { code: 'conflict' });
  const again = { ...release, revision: released.revision };
  await assert.rejects(world.service.releasePage('a', again), { code: 'action' });
  assert.equal(world.writes.length, 1);

  assert.equal((await world.service.previewPage('b', 'guide')).action, 'create');
  const next = await world.service.previewPage('a', 'guide');
  assert.equal(next.action, 'create');
  assert.notEqual(next.edition, release.edition);
  assert.equal((await publish(world, 'a')).page_results?.length, 1);
  assert.equal(world.writes.length, 2);
});

test('a hold stays unless everything confirms that the write never arrived', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  const held = await interrupt(world, 'a');
  const release = releaseOf(held);
  const { service, pages, clock } = world;
  const attempt = (change: Partial<PageReleaseRequest> = {}): Promise<Task> =>
    service.releasePage('a', { ...release, ...change });

  await assert.rejects(attempt({ stopped: false }), { code: 'invalid', message: /両方/ });
  await assert.rejects(attempt({ absent: false }), {
    code: 'invalid',
    message: /改名・移動先.*両方.*分からなければ解除せず/,
  });
  await assert.rejects(attempt({ edition: '0'.repeat(20) }), { code: 'conflict' });
  await assert.rejects(attempt({ revision: release.revision - 1 }), { code: 'conflict' });
  // Another task cannot end the hold, although it has the same destination.
  const { revision } = await world.get('b');
  await assert.rejects(service.releasePage('b', { ...release, revision }), { code: 'action' });

  const { time } = clock;
  clock.time = held.updated + 179_999;
  await assert.rejects(attempt(), { code: 'action', message: /3分後/ });
  clock.time = time;

  world.configure({ pages: { guide: { ...target, title: '別の案内' } } });
  await assert.rejects(attempt(), { code: 'conflict', message: /元に戻して/ });
  world.configure({});

  const { confirmUnwritten } = pages;
  for (const code of ['unknown', 'changed', 'unreadable', 'secret']) {
    pages.confirmUnwritten = async () => {
      throw failure(code);
    };
    await assert.rejects(attempt(), { code: 'external', message: /保留を続けます/ });
  }
  assert.deepEqual(await world.get('a'), held);
  await assert.rejects(service.previewPage('b', 'guide'), { code: 'conflict', message: /未確認の反映/ });
  assert.equal(world.writes.length, 1);

  pages.confirmUnwritten = confirmUnwritten;
  clock.time = held.updated + 180_000;
  assert.equal((await attempt()).page_pending, undefined);
});

test('a released update keeps the last confirmed page, and a change by others is told', async () => {
  for (const changed of [false, true]) {
    const world = createWorld();
    await world.deliver('a', guide('概要'));
    await world.deliver('b', guide('別の概要'));
    const [first] = (await publish(world, 'a')).page_results ?? [];
    const held = await interrupt(world, 'b');
    const asked: string[] = [];
    world.pages.confirmUnwritten = async (_target, { edition }, id) => {
      asked.push(edition, id);
      return { changed };
    };
    const release = releaseOf(held);
    await world.service.releasePage('b', release);
    assert.deepEqual(asked, [release.edition, '81']);
    assert.equal(world.store.events.at(-1)?.detail.includes('変更されています'), changed);

    // The next write is compared with this page again, so it replaces no change.
    const next = await world.service.previewPage('b', 'guide');
    assert.deepEqual([next.action, next.previous?.edition], ['update', first?.edition]);
    assert.equal(world.writes.length, 2);
  }
});

test('a write that certainly did not happen releases the destination', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await world.deliver('b', guide('別の概要'));
  await publish(world, 'a');
  const { apply } = world.pages;
  world.pages.apply = async () => {
    throw failure('rejected');
  };
  await assert.rejects(publish(world, 'b'), { code: 'external', message: '連携先の説明' });
  assert.deepEqual(world.store.events.at(-1), { kind: 'page_not_applied', detail: '連携先の説明' });
  assert.equal((await world.get('b')).page_pending, undefined);

  world.pages.apply = apply;
  const preview = await world.service.previewPage('b', 'guide');
  assert.equal(preview.previous?.id, '81');
  assert.equal((await publish(world, 'b')).page_results?.length, 1);
});

test('a cancellation loses no result of a write', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  await assert.rejects(publish(world, 'a', AbortSignal.abort()), { name: 'AbortError' });
  assert.equal((await world.get('a')).revision, 1);
  assert.equal(world.writes.length, 0);

  const caller = new AbortController();
  world.pages.apply = async (_target, page) => {
    caller.abort();
    return receiptOf(page);
  };
  const done = await publish(world, 'a', caller.signal);
  assert.equal(done.page_pending, undefined);
  assert.equal(done.page_results?.length, 1);
});

test('a stopped source blocks a publication through every derived result', async () => {
  for (const stopped of ['origin@1', 'derived@1', 'a@1']) {
    const world = createWorld();
    await world.deliver('origin', finding);
    await world.deliver('derived', finding, { from: ['origin@1'] });
    const { revision } = await world.deliver('a', guide('概要'), { from: ['derived@1'] });
    const { preview } = await world.service.previewPage('a', 'guide');
    await world.withdraw(stopped);
    const current = stopped === 'a@1' ? revision + 1 : revision;
    await assert.rejects(world.service.publishPage('a', current, 'guide', preview), { code: 'sharing' });
    assert.equal(world.writes.length, 0);
  }
});

test('only the latest edition and those that it derives from decide about a publication', async () => {
  const world = createWorld();
  await world.deliver('origin', finding);
  await world.deliver('a', guide('概要'), { from: ['origin@1'] });
  await world.revise('a', guide('訂正後の概要'));
  await world.revise('origin', finding);
  await world.withdraw('a@1');
  await world.withdraw('origin@2');
  const { ref, document } = await world.service.previewPage('a', 'guide');
  assert.deepEqual([ref, document.intro], ['a@2', '訂正後の概要']);
  await world.withdraw('origin@1');
  await assert.rejects(world.service.previewPage('a', 'guide'), { code: 'sharing' });

  // An earlier edition never stands in for a stopped one.
  await world.deliver('b', guide('概要'));
  await world.revise('b', guide('訂正後の概要'));
  await world.withdraw('b@2');
  await assert.rejects(world.service.previewPage('b', 'guide'), { code: 'sharing' });
});

test('a text that is replaced during its publication is not written', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  const { preview } = await world.service.previewPage('a', 'guide');
  const settings = async (): Promise<Settings> => {
    await world.revise('a', guide('訂正後の概要'));
    return world.deps.settings();
  };
  const service = pagesFor({ ...world.deps, settings });
  await assert.rejects(service.publishPage('a', 1, 'guide', preview), { code: 'conflict' });

  // The confirmation of the earlier text does not extend to the new one.
  await assert.rejects(world.service.publishPage('a', 2, 'guide', preview), { code: 'conflict' });
  assert.equal(world.writes.length, 0);
  const next = await world.service.previewPage('a', 'guide');
  assert.deepEqual([next.ref, next.action], ['a@2', 'create']);
});

test('one reading of the settings gives both the permission and the destination', async () => {
  const world = createWorld();
  await world.deliver('origin', finding);
  await world.deliver('a', guide('概要'), { from: ['origin@1'] });
  let readings = 0;
  const settings = (): Promise<Settings> => {
    readings += 1;
    return world.deps.settings();
  };
  await createPagePublishing({ ...world.deps, settings }).previewPage('a', 'guide');
  assert.equal(readings, 1);
});

test('a source from outside of the current scope blocks a publication', async () => {
  const world = createWorld();
  const scope = { source_paths: ['docs'] };
  const pinned: Pinned = { ...fixed, project: { ...fixed.project, ...scope } };
  await world.deliver('origin', finding);
  await world.deliver('a', guide('概要'), { from: ['origin@1'], pinned });
  await world.deliver('b', guide('別の概要'), { pinned });
  world.configure(scope);
  await assert.rejects(world.service.previewPage('a', 'guide'), { code: 'sharing' });
  assert.equal((await world.service.previewPage('b', 'guide')).ref, 'b@1');
});

test('a reduced permission blocks a publication, but not the reading of its result', async () => {
  const world = createWorld();
  await world.deliver('origin', finding);
  await world.deliver('a', guide('概要'), { from: ['origin@1'] });
  const { preview } = await world.service.previewPage('a', 'guide');
  const reductions: Partial<Project>[] = [
    { source_paths: ['src'] },
    { path: '/another' },
    { github: 'example/another' },
    { branch: 'another' },
    { contexts: ['another'] },
    { backends: ['another'] },
  ];
  for (const reduction of reductions) {
    world.configure(reduction);
    await assert.rejects(world.service.publishPage('a', 1, 'guide', preview), { code: 'scope' });
  }
  world.configure({});
  world.config.backends = {};
  await assert.rejects(world.service.publishPage('a', 1, 'guide', preview), { code: 'scope' });
  world.config.backends = { local: fixed.backend };
  assert.equal(world.writes.length, 0);

  const { revision } = await interrupt(world, 'a');
  await world.withdraw('origin@1');
  world.configure({ source_paths: ['src'] });
  assert.equal((await world.service.reconcilePage('a', revision, '81')).page_results?.length, 1);
  world.configure({});
  await assert.rejects(world.service.previewPage('a', 'guide'), { code: 'sharing' });
});

/** Delivers a page about a lesson that was derived from a decision of another task. */
async function deliverLessonPage({ deliver, deps }: World): Promise<void> {
  const action = '負の在庫を 0 と表示していない。';
  const record: DecisionRecord = {
    id: 'r1',
    candidate_id: 'v1',
    digest: 'v1',
    inputs: 'i1',
    reports: {},
    judgment: { verdict: 'change', action, responses: [] },
  };
  const version: Version = { delta: {}, patch: '' };
  const trial: Trial = {
    candidate: 'v1',
    digest: digest(version),
    status: 'changes_requested',
    summary: '',
    decision: action,
    criteria: [],
    required: 0,
    exits: [],
    record: 'decision/r1',
    record_digest: digest(record),
  };
  const source = await deliver('trial', nothing, {
    trial,
    changes: { state: 'blocked', stage: 'decide', decisions: [record] },
    objects: [evidence('decision/r1', record), evidence('version/v1', version)],
  });
  const study = createStudy(await original(deps, source, 'decision-1'));
  await deliver('lesson', finding, { from: ['trial@1'], changes: { study } });
  await deliver('a', guide('概要'), { from: ['lesson@1'] });
}

test('a page about a lesson is published only while the record behind it may be used', async () => {
  const world = createWorld();
  await deliverLessonPage(world);
  const { preview } = await world.service.previewPage('a', 'guide');
  const annotate = (revision: number, mode: Feedback['mode']): Promise<void> => {
    const note: Feedback = { revision, ref: 'decision-1', mode, reason: '後日の確認' };
    const add = (task: Task): void => void (task.feedback = [...(task.feedback ?? []), note]);
    return world.change('trial', add, [evidence(`feedback/${revision}`, note)]);
  };

  // The withdrawal leaves no trace in the trial or in the lesson.
  await annotate(2, 'withdraw');
  await assert.rejects(world.service.publishPage('a', 1, 'guide', preview), { code: 'sharing' });
  assert.equal(world.writes.length, 0);

  await annotate(3, 'clear');
  const done = await world.service.publishPage('a', 1, 'guide', preview);
  assert.equal(done.page_results?.length, 1);
  assert.equal(world.writes.length, 1);
});

test('a lesson whose record is lost or no longer the same is not published', async () => {
  const lost = createWorld();
  await deliverLessonPage(lost);
  lost.store.contents.delete('trial/decision/r1');
  await assert.rejects(lost.service.previewPage('a', 'guide'), { code: 'snapshot' });

  const other = createWorld();
  await deliverLessonPage(other);
  await other.change('lesson', (task) => (task.study = { ref: 'decision-1', fingerprint: 'another' }));
  await assert.rejects(other.service.previewPage('a', 'guide'), { code: 'snapshot' });
});

test('a pending write is reconciled only with the settings it started with', async () => {
  const world = createWorld();
  await world.deliver('a', guide('概要'));
  const pending = await interrupt(world, 'a');
  const alterations: Partial<Project>[] = [
    { pages: {} },
    { pages: { guide: { ...target, title: '別の案内' } } },
    { pages: { guide: { ...target, secret: 'env:OTHER' } } },
  ];
  for (const alteration of alterations) {
    world.configure(alteration);
    await assert.rejects(world.service.reconcilePage('a', pending.revision, '81'), {
      code: 'conflict',
      message: /元に戻して/,
    });
  }
  assert.deepEqual(await world.get('a'), pending);
});

test('missing or replaced evidence and a failed store never lead to a write', async () => {
  const world = createWorld();
  await world.deliver('origin', finding);
  await world.deliver('a', guide('概要'), { from: ['origin@1'] });
  const { preview } = await world.service.previewPage('a', 'guide');
  const attempt = (deps = world.deps): Promise<Task> => pagesFor(deps).publishPage('a', 1, 'guide', preview);

  for (const name of ['a/artifact/a@1', 'a/pin', 'origin/artifact/origin@1', 'origin/pin']) {
    const original = world.store.contents.get(name);
    assert.ok(original);
    world.store.contents.set(name, Buffer.from('{}'));
    await assert.rejects(attempt(), { code: 'snapshot' });
    world.store.contents.delete(name);
    await assert.rejects(attempt(), { code: 'snapshot' });
    world.store.contents.set(name, original);
  }

  const unreachable = async (): Promise<never> => {
    throw new StoreError('database');
  };
  const store = { ...world.store, page: unreachable };
  await assert.rejects(attempt({ ...world.deps, store }), { code: 'database' });
  const settings = async (): Promise<never> => {
    throw new Error('設定元に接続できません');
  };
  await assert.rejects(attempt({ ...world.deps, settings }), { code: 'external' });
  assert.equal(world.writes.length, 0);
});
