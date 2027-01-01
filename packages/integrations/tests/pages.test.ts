import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { unconfirmedWrite } from '@sacty/application/ports';
import type { Secrets } from '@sacty/config/secrets';
import type { PageTarget } from '@sacty/contracts/config';
import type { Page } from '@sacty/contracts/policy';
import type { PagePreview, PageReceipt, PreparedPage } from '@sacty/contracts/task';

import { outbound } from '@sacty/system/outbound';
import { createPages, PageError } from '../src/pages.js';
import { connect } from '../src/pages/client.js';
import type { PageFailure } from '../src/pages.js';
import { confluenceView, notionChild, notionText, places, startRemote } from './pages/remote.js';
import type { Provider, Remote, Reply, StoredPage } from './pages/remote.js';

const providers: readonly Provider[] = ['confluence', 'notion'];
const title = 'ご利用案内';
const page: Page = {
  title: '下書きの題名',
  intro: ' 概要 ',
  sections: [{ heading: '手順', paragraphs: ['一つ目。'] }],
};
const next: Page = { ...page, intro: '新しい概要' };
const otherIds = { confluence: '82', notion: '33333333-3333-3333-3333-333333333333' };

/** A mock never needs a secret, so asking for one fails the test. */
const noSecrets: Secrets = () => Promise.reject(new Error('synthetic'));
const pages = createPages(noSecrets);

interface World {
  remote: Remote;
  target: PageTarget;
  publish(text: Page, seed: string, previous?: PageReceipt): Promise<PageReceipt>;
}

function targetFor(provider: Provider, url: string): PageTarget {
  const { parent, space } = places[provider];
  return { provider, title, parent, site: '', space, email: '', secret: '', mock_url: url };
}

function prepare(target: PageTarget, text: Page, seed: string, previous?: PageReceipt): PreparedPage {
  return pages.prepare(target, text, previous, seed);
}

async function createWorld(t: TestContext, provider: Provider): Promise<World> {
  const remote = await startRemote(t, provider);
  const target = targetFor(provider, remote.url);
  return {
    remote,
    target,
    publish: (text, seed, previous) => pages.apply(target, prepare(target, text, seed, previous)),
  };
}

async function failure(result: Promise<unknown>, code: PageFailure): Promise<PageError> {
  try {
    await result;
  } catch (error) {
    assert.ok(error instanceof PageError);
    assert.equal(error.code, code);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.message, /synthetic/);
    return error;
  }
  return assert.fail(`expected ${code}`);
}

function sent({ writes }: Remote): unknown[] {
  return writes.map(({ method, path, body }) => ({ method, path, body }));
}

test('a cancellation while queued proves that the write was not sent', async (t) => {
  const { remote, target } = await createWorld(t, 'confluence');
  const cancel = new AbortController();
  const client = await connect(target, noSecrets, cancel.signal);
  await Promise.all(Array.from({ length: 10 }, () => outbound('confluence', remote.url, async () => {})));
  const waiting = client.write('PUT', '/page', page);
  cancel.abort();
  await failure(waiting, 'unreachable');
  assert.equal(remote.calls.length, 0);
});

test('a preview fixes the destination, the text and the edition', () => {
  const url = 'http://127.0.0.1:2911';
  const target = targetFor('confluence', url);
  const prepared = prepare(target, page, 'first');
  assert.deepEqual(prepared, {
    action: 'create',
    provider: 'confluence',
    origin: url,
    parent: '42',
    space: '7',
    mock: true,
    document: { title, intro: '概要', sections: page.sections },
    edition: prepared.edition,
  });
  assert.match(prepared.edition, /^[0-9a-f]{20}$/);
  assert.equal(page.title, '下書きの題名');
  assert.equal(prepare(target, page, 'first').edition, prepared.edition);
  assert.notEqual(prepare(target, page, 'second').edition, prepared.edition);
  assert.notEqual(prepare(target, next, 'first').edition, prepared.edition);

  assert.throws(() => prepare({ ...target, parent: '../42' }, page, 'first'));
  assert.throws(() => prepare(target, { ...page, intro: '一行目\n二行目' }, 'first'));
});

test('a damaged receipt leads to neither an update nor another page', () => {
  const target = targetFor('confluence', 'http://127.0.0.1:2911');
  const receipt: PageReceipt = {
    id: '81',
    version: '1',
    url: '',
    edition: 'a'.repeat(20),
    text_hash: 'text',
    body_hash: 'body',
  };
  assert.equal(prepare(target, page, 'first', receipt).action, 'update');
  const damages: Partial<PageReceipt>[] = [
    { id: '' },
    { id: '42' },
    { id: '../81' },
    { version: '' },
    { version: '0' },
    { version: '1.5' },
    { edition: '' },
    { body_hash: '' },
  ];
  for (const damage of damages) {
    assert.throws(() => prepare(target, page, 'first', { ...receipt, ...damage }), { code: 'changed' });
  }
});

test('Confluence receives the registered place and the next version', async (t) => {
  const { remote, publish } = await createWorld(t, 'confluence');
  const created = await publish(page, 'first');
  const updated = await publish(next, 'second', created);
  const content = (intro: string, { edition }: PageReceipt): unknown => ({
    representation: 'storage',
    value: `<p>${intro}</p><h2>手順</h2><p>一つ目。</p><p>資料版 ${edition}</p>`,
  });
  assert.deepEqual(sent(remote), [
    {
      method: 'POST',
      path: '/wiki/api/v2/pages',
      body: { status: 'current', title, spaceId: '7', parentId: '42', body: content('概要', created) },
    },
    {
      method: 'PUT',
      path: '/wiki/api/v2/pages/81',
      body: {
        id: '81',
        status: 'current',
        title,
        body: content('新しい概要', updated),
        version: { number: 2, message: `資料版 ${updated.edition}` },
      },
    },
  ]);
  const account = Buffer.from('test@example.invalid:mock-only').toString('base64');
  assert.ok(remote.calls.every(({ headers }) => headers.authorization === `Basic ${account}`));
});

test('Notion receives the registered place and the exact previous text', async (t) => {
  const { remote, publish } = await createWorld(t, 'notion');
  const created = await publish(page, 'first');
  const updated = await publish(next, 'second', created);
  const content = (intro: string, { edition }: PageReceipt): string =>
    `${intro}\n\n## 手順\n\n一つ目。\n\n資料版 ${edition}`;
  const { id, parent } = places.notion;
  assert.deepEqual(sent(remote), [
    {
      method: 'POST',
      path: '/v1/pages',
      body: {
        parent: { type: 'page_id', page_id: parent },
        properties: { title: { type: 'title', title: [{ type: 'text', text: { content: title } }] } },
        markdown_version: 'v2',
        markdown: content('概要', created),
      },
    },
    {
      method: 'PATCH',
      path: `/v1/pages/${id}/markdown`,
      body: {
        type: 'update_content',
        markdown_version: 'v2',
        update_content: {
          content_updates: [{ old_str: content('概要', created), new_str: content('新しい概要', updated) }],
        },
      },
    },
  ]);
  for (const { headers } of remote.calls) {
    assert.equal(headers.authorization, 'Bearer mock-only');
    assert.equal(headers['notion-version'], '2026-12-01');
  }
});

for (const provider of providers) {
  const { id, parent } = places[provider];

  test(`${provider}: the same page is created, verified and updated`, async (t) => {
    const { remote, publish } = await createWorld(t, provider);
    const created = await publish(page, 'first');
    assert.equal(created.id, id);
    assert.ok(created.url.startsWith(`${remote.url}/`));

    assert.deepEqual(await publish(page, 'second', created), created);
    assert.equal(remote.writes.length, 1);

    const updated = await publish(next, 'third', created);
    assert.equal(remote.writes.length, 2);
    assert.equal(updated.id, id);
    assert.notEqual(updated.version, created.version);
    assert.notEqual(updated.edition, created.edition);
  });

  test(`${provider}: a page that somebody changed is never written`, async (t) => {
    const { remote, publish } = await createWorld(t, provider);
    const created = await publish(page, 'first');
    const original = remote.stored;
    const edits: Partial<StoredPage>[] = [
      { title: '別の題名' },
      { parent: otherIds[provider] },
      { body: `${original.body}!` },
      { version: 5 },
    ];
    for (const edit of edits) {
      remote.page = { ...original, ...edit };
      await failure(publish(next, 'second', created), 'changed');
      await failure(publish(page, 'second', created), 'changed');
    }
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: a page that cannot be read completely is never written`, async (t) => {
    const { remote, publish } = await createWorld(t, provider);
    const created = await publish(page, 'first');
    const replies: Reply[] = [
      { status: 403, body: 'synthetic' },
      { status: 404 },
      { status: 307, headers: { Location: '/other' } },
      { body: 'synthetic' },
      { body: `"${'x'.repeat(4 * 1024 * 1024)}"` },
      { drop: true },
    ];
    for (const reply of replies) {
      remote.before = () => reply;
      await failure(publish(next, 'second', created), 'unreadable');
    }
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: a refused write is conclusive`, async (t) => {
    const { remote, publish } = await createWorld(t, provider);
    const refuse = async (previous?: PageReceipt): Promise<void> => {
      for (const [status, code] of [
        [409, 'changed'],
        [412, 'changed'],
        [400, 'rejected'],
        [403, 'rejected'],
        [429, 'rejected'],
      ] as const) {
        const before = remote.writes.length;
        remote.before = ({ method }) => (method === 'GET' ? undefined : { status, body: 'synthetic' });
        await failure(publish(next, 'second', previous), code);
        assert.equal(remote.writes.length, before + 1);
      }
      remote.before = () => undefined;
    };
    await refuse();
    await refuse(await publish(page, 'first'));
  });

  test(`${provider}: an unclear answer is reconciled without another write`, async (t) => {
    const { remote, target, publish } = await createWorld(t, provider);
    const replies: Reply[] = [
      { drop: true },
      { status: 500, body: 'synthetic' },
      { status: 202 },
      { status: 307, headers: { Location: '/other' } },
      { body: 'synthetic' },
      { body: {} },
    ];
    for (const reply of replies) {
      remote.page = undefined;
      remote.after = (_call, answer) => answer;
      const created = await publish(page, 'first');
      remote.after = ({ method }, answer) => (method === 'GET' ? answer : reply);

      const update = prepare(target, next, 'second', created);
      remote.calls.length = 0;
      const lostUpdate = await failure(pages.apply(target, update), 'unknown');
      assert.equal(lostUpdate.id, id);
      assert.equal(remote.writes.length, 1);
      assert.equal((await pages.reconcile(target, update, id)).edition, update.edition);
      assert.equal(remote.writes.length, 1);

      remote.page = undefined;
      const creation = prepare(target, page, 'third');
      remote.calls.length = 0;
      const lostCreation = await failure(pages.apply(target, creation), 'unknown');
      assert.equal(lostCreation.id, undefined);
      assert.equal(remote.calls.length, 1);
      assert.equal((await pages.reconcile(target, creation, id)).edition, creation.edition);
      assert.equal(remote.writes.length, 1);
    }
  });

  test(`${provider}: a created page that cannot be read back keeps its ID`, async (t) => {
    const { remote, target } = await createWorld(t, provider);
    const prepared = prepare(target, page, 'first');
    remote.before = ({ method }) => (method === 'GET' ? { status: 403 } : undefined);
    const error = await failure(pages.apply(target, prepared), 'unknown');
    assert.equal(error.id, id);

    remote.before = () => undefined;
    const receipt = await pages.reconcile(target, prepared, id);
    assert.deepEqual(await pages.apply(target, prepare(target, page, 'second', receipt)), receipt);
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: a reconciliation adopts no other page`, async (t) => {
    const { remote, target, publish } = await createWorld(t, provider);
    const creation = prepare(target, page, 'first');
    const reconcile = (prepared: PreparedPage, given: string): Promise<PageReceipt> =>
      pages.reconcile(target, prepared, given);

    for (const given of ['', parent, `../${id}`]) await failure(reconcile(creation, given), 'unknown');
    assert.equal(remote.calls.length, 0);
    await failure(reconcile(creation, id), 'unreadable');

    // The same text of another write carries another edition.
    const created = await publish(page, 'other');
    await failure(reconcile(creation, id), 'unknown');
    const update = prepare(target, next, 'second', created);
    await failure(reconcile(update, id), 'unknown');
    await failure(reconcile(update, otherIds[provider]), 'unknown');

    remote.page = { ...remote.stored, title: '別の題名' };
    await failure(reconcile(creation, id), 'changed');
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: an update counts as unwritten only while the page does not show it`, async (t) => {
    const { remote, target, publish } = await createWorld(t, provider);
    const created = await publish(page, 'first');
    const original = remote.stored;
    const update = prepare(target, next, 'second', created);
    const inspect = (): Promise<{ changed: boolean }> => pages.confirmUnwritten(target, update, id);
    assert.deepEqual(await inspect(), { changed: false });

    remote.page = { ...original, body: `${original.body}!`, version: 5 };
    assert.deepEqual(await inspect(), { changed: true });
    remote.page = { ...original, title: '別の題名' };
    await failure(inspect(), 'changed');
    remote.page = undefined;
    await failure(inspect(), 'unreadable');
    await failure(pages.confirmUnwritten(target, update, otherIds[provider]), 'unknown');
    assert.equal(remote.writes.length, 1);

    remote.page = original;
    await pages.apply(target, update);
    await failure(inspect(), 'unknown');
    // An edit since then does not hide that the update has arrived.
    remote.page = { ...remote.stored, body: `${remote.stored.body}!`, version: 9 };
    await failure(inspect(), 'unknown');
    assert.equal(remote.writes.length, 2);
  });

  test(`${provider}: a creation counts as unwritten only if no page can be its result`, async (t) => {
    const { remote, target, publish } = await createWorld(t, provider);
    const creation = prepare(target, page, 'first');
    const inspect = (given: string): Promise<{ changed: boolean }> =>
      pages.confirmUnwritten(target, creation, given);
    assert.deepEqual(await inspect(''), { changed: false });
    for (const given of [parent, `../${id}`]) await failure(inspect(given), 'unknown');

    // The service has reported this page. Not finding it can also mean that it is hidden now.
    await failure(inspect(id), 'unreadable');
    const trashed: Reply = { body: { id, status: 'trashed', in_trash: true } };
    remote.before = ({ path }) => (path.includes(`/pages/${id}`) ? trashed : undefined);
    assert.deepEqual(await inspect(id), { changed: false });
    remote.before = () => undefined;

    // Whoever created it, a page with the title needs a person to look at it.
    await publish(page, 'other');
    for (const given of ['', id]) await failure(inspect(given), 'unknown');
    remote.page = { ...remote.stored, title: '別の題名' };
    await failure(inspect(id), 'unknown');

    for (const reply of [{ status: 403 }, { status: 404 }, { body: {} }, { drop: true }]) {
      remote.before = () => reply;
      await failure(inspect(''), 'unreadable');
    }
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: only a person can rule out a lost creation that was renamed or moved`, async (t) => {
    const { remote, target } = await createWorld(t, provider);
    const creation = prepare(target, page, 'first');
    const inspect = (): Promise<{ changed: boolean }> => pages.confirmUnwritten(target, creation, '');
    remote.after = ({ method }, reply) => (method === 'GET' ? reply : { drop: true });
    const lost = await failure(pages.apply(target, creation), 'unknown');
    assert.equal(lost.id, undefined);
    const created = remote.stored;
    await failure(inspect(), 'unknown');

    // The limit of the inspection: without an ID, it only has the title to go by.
    const missed: Partial<StoredPage>[] = [{ title: '別の題名' }];
    // Confluence still finds the title anywhere in the space.
    if (provider === 'notion') missed.push({ parent: otherIds.notion });
    for (const edit of missed) {
      remote.page = { ...created, ...edit };
      assert.deepEqual(await inspect(), { changed: false });
      // The edition still identifies the page to a person who looks for it.
      assert.ok(remote.stored.body.includes(`資料版 ${creation.edition}`));
    }

    remote.page = created;
    assert.equal((await pages.reconcile(target, creation, id)).edition, creation.edition);
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: only an unchanged preparation is sent`, async (t) => {
    const { remote, target } = await createWorld(t, provider);
    const prepared = prepare(target, page, 'first');
    const alterations: Partial<PreparedPage>[] = [
      { action: 'verify' },
      { origin: 'https://service.example' },
      { parent: otherIds[provider] },
      { space: '8' },
      { mock: false },
      { edition: '<p>' },
      { document: { ...prepared.document, title: '別の題名' } },
    ];
    for (const alteration of alterations) {
      await failure(pages.apply(target, { ...prepared, ...alteration }), 'changed');
    }
    await failure(pages.apply({ ...target, title: '別の題名' }, prepared), 'changed');
    await failure(pages.apply({ ...target, parent: '' }, prepared), 'changed');
    assert.equal(remote.calls.length, 0);

    const preview: PagePreview = { ...prepared, target: 'guide', ref: 'ref', revision: 1, preview: 'digest' };
    assert.equal((await pages.apply(target, preview)).edition, prepared.edition);
  });

  test(`${provider}: a cancellation prevents a write but never interrupts one`, async (t) => {
    const { remote, target } = await createWorld(t, provider);
    const creation = prepare(target, page, 'first');
    await failure(pages.apply(target, creation, AbortSignal.abort()), 'unreachable');
    assert.equal(remote.calls.length, 0);

    const cancel = new AbortController();
    remote.before = () => {
      cancel.abort();
      return undefined;
    };
    const created = await pages.apply(target, creation, cancel.signal);
    assert.equal(created.id, id);

    const update = prepare(target, next, 'second', created);
    await failure(pages.apply(target, update, cancel.signal), 'unreadable');
    assert.equal(remote.writes.length, 1);
  });

  test(`${provider}: a write without a connection is known to be unsent`, async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    server.close();
    await once(server, 'close');

    const target = targetFor(provider, `http://127.0.0.1:${address.port}`);
    await failure(pages.apply(target, prepare(target, page, 'first')), 'unreachable');
  });
}

test('an unpublished edit in Confluence stops an update', async (t) => {
  const { remote, publish } = await createWorld(t, 'confluence');
  const created = await publish(page, 'first');
  remote.draft = remote.stored;
  await failure(publish(next, 'second', created), 'changed');
  assert.equal(remote.writes.length, 1);

  // Without a draft, the service can also answer with the published page.
  remote.before = ({ path }) =>
    path.endsWith('&get-draft=true') ? { body: confluenceView(remote.stored, 'current') } : undefined;
  await publish(next, 'second', created);
  assert.equal(remote.writes.length, 2);
});

test('an empty listing from Confluence counts only while the registered parent is visible', async (t) => {
  const { remote, target } = await createWorld(t, 'confluence');
  const { parent, space } = places.confluence;
  const creation = prepare(target, page, 'first');
  const answers: [Reply, PageFailure][] = [
    [{ status: 403 }, 'unreadable'],
    [{ status: 404 }, 'unreadable'],
    [{ body: { id: parent, status: 'trashed', spaceId: space } }, 'changed'],
    [{ body: { id: parent, status: 'current', spaceId: '8' } }, 'changed'],
  ];
  for (const [reply, code] of answers) {
    remote.before = ({ path }) => (path === `/wiki/api/v2/pages/${parent}` ? reply : undefined);
    await failure(pages.confirmUnwritten(target, creation, ''), code);
  }
  assert.equal(remote.writes.length, 0);
});

test('an incomplete text from Notion stops an update', async (t) => {
  const { remote, publish } = await createWorld(t, 'notion');
  const created = await publish(page, 'first');
  for (const part of [{ truncated: true }, { unknown_block_ids: ['block'] }, { warnings: ['synthetic'] }]) {
    remote.after = ({ path }, reply) =>
      path.includes('/markdown') ? { body: { ...notionText(remote.stored), ...part } } : reply;
    await failure(publish(next, 'second', created), 'unreadable');
  }
  assert.equal(remote.writes.length, 1);
});

test('a warning from Notion is conclusive only if the page stayed the same', async (t) => {
  const { remote, publish } = await createWorld(t, 'notion');
  const created = await publish(page, 'first');
  const original = remote.stored;
  const warn = (part: object): Reply => ({
    body: { ...notionText(original), warnings: ['synthetic'], ...part },
  });

  remote.before = ({ method }) => (method === 'PATCH' ? warn({}) : undefined);
  await failure(publish(next, 'second', created), 'rejected');

  remote.before = ({ method }) => (method === 'PATCH' ? warn({ truncated: true }) : undefined);
  await failure(publish(next, 'second', created), 'unknown');

  remote.before = () => undefined;
  remote.after = ({ method }, reply) => (method === 'PATCH' ? warn({}) : reply);
  await failure(publish(next, 'second', created), 'unknown');
  assert.equal(remote.writes.length, 4);
});

test('every child in Notion is listed before a creation counts as unwritten', async (t) => {
  const { remote, target } = await createWorld(t, 'notion');
  const creation = prepare(target, page, 'first');
  const inspect = (): Promise<{ changed: boolean }> => pages.confirmUnwritten(target, creation, '');
  const list = (last: unknown): void => {
    remote.before = ({ path }) => {
      if (path.includes('start_cursor=second')) return { body: last };
      return { body: { results: [notionChild('別の題名')], has_more: true, next_cursor: 'second' } };
    };
  };
  list({ results: [], has_more: false, next_cursor: null });
  assert.deepEqual(await inspect(), { changed: false });
  list({ results: [notionChild(title)], has_more: false, next_cursor: null });
  await failure(inspect(), 'unknown');
  list({ results: [], has_more: true, next_cursor: null });
  await failure(inspect(), 'unreadable');
  // A listing that never ends rules nothing out.
  list({ results: [], has_more: true, next_cursor: 'second' });
  await failure(inspect(), 'unreadable');
  assert.equal(remote.writes.length, 0);
});

test('nothing is sent without a usable secret', async () => {
  const target: PageTarget = { ...targetFor('notion', ''), secret: 'env:SYNTHETIC_TOKEN' };
  const prepared = prepare(target, page, 'first');
  assert.equal(prepared.origin, 'https://api.notion.com');
  assert.equal(prepared.mock, undefined);
  const unusable = ['', 'two words', 'line\n', '合言葉'];
  for (const secrets of [
    noSecrets,
    ...unusable.map(
      (value): Secrets =>
        () =>
          Promise.resolve(value),
    ),
  ]) {
    await failure(createPages(secrets).apply(target, prepared), 'secret');
  }
});

test('only an unclear result keeps a write open for the application', () => {
  for (const code of ['secret', 'changed', 'unreadable', 'unreachable', 'rejected'] as const) {
    assert.equal(unconfirmedWrite(new PageError(code)), undefined);
  }
  assert.deepEqual(unconfirmedWrite(new PageError('unknown')), {});
  assert.deepEqual(unconfirmedWrite(new PageError('unknown', '81')), { id: '81' });
});
