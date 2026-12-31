import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { OpenedStore } from '@sacty/contracts/store';
import type { TaskPosition } from '@sacty/contracts/task';

import { openStore } from '../src/index.js';
import { checkJournal } from './journal-behavior.js';
import { privateDirectory, sampleDraft, sampleProposal, sampleTask, temporaryDirectory } from './support.js';

const databaseFile = 'sacty-v2.db';
const created = { kind: 'created', detail: '' };

function open(directory: string): Promise<OpenedStore> {
  return openStore({ driver: 'sqlite', directory });
}

/** Creates an empty journal and returns the path of its database. */
async function makeJournal(directory: string): Promise<string> {
  await (await open(directory)).close();
  return join(directory, databaseFile);
}

function makeDatabase(path: string, statements: string): void {
  const db = new DatabaseSync(path);
  db.exec(statements);
  db.close();
}

function startProcess(directory: string, role: 'create' | 'hold'): ChildProcess {
  return fork(fileURLToPath(new URL('./fixtures/local-process.ts', import.meta.url)), [directory, role]);
}

/** Includes the modification times, so rewriting the same bytes and adding a WAL both count as a change. */
function contents(directory: string): string[] {
  return readdirSync(directory)
    .sort()
    .map((name) => {
      const path = join(directory, name);
      const info = lstatSync(path);
      const data = info.isFile() ? readFileSync(path).toString('base64') : '';
      return [name, info.mode, info.size, info.mtimeMs, data].join(' ');
    });
}

test('SQLite keeps the journal', async (t) => {
  const directory = privateDirectory(t);
  await checkJournal(t, () => open(directory));
  assert.deepEqual(readdirSync(directory), [databaseFile]);
});

type Setup = (directory: string, elsewhere: string, t: TestContext) => void | Promise<void>;

const database = (statements: string): Setup => {
  return (directory) => makeDatabase(join(directory, databaseFile), statements);
};

const foreign: Record<string, Setup> = {
  'another product': database('CREATE TABLE notes(id INTEGER); INSERT INTO notes VALUES(7);'),
  'another product with a WAL': database('PRAGMA journal_mode=WAL; CREATE TABLE notes(id INTEGER);'),
  'another marker': database('PRAGMA application_id=7;'),
  'a table with the same name': database('CREATE TABLE tasks(id INTEGER, title TEXT);'),
  'a journal without tables': database('PRAGMA application_id=1395807794; PRAGMA user_version=2;'),
  'an older format': async (directory) => makeDatabase(await makeJournal(directory), 'PRAGMA user_version=1;'),
  'a newer format': async (directory) => makeDatabase(await makeJournal(directory), 'PRAGMA user_version=3;'),
  'a missing table': async (directory) => makeDatabase(await makeJournal(directory), 'DROP TABLE page_slots;'),
  'an empty file': (directory) => writeFileSync(join(directory, databaseFile), ''),
  'a text file': (directory) => writeFileSync(join(directory, databaseFile), 'メモ'),
  'a file that was cut off': async (directory) => truncateSync(await makeJournal(directory), 4096),
  'a damaged header': async (directory) => {
    const path = await makeJournal(directory);
    writeFileSync(path, readFileSync(path).fill(0, 0, 16));
  },
  'another product in use': (directory, elsewhere, t) => {
    const source = join(elsewhere, 'source.db');
    const db = new DatabaseSync(source);
    t.after(() => db.close());
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE notes(id INTEGER);');
    for (const suffix of ['', '-wal']) copyFileSync(source + suffix, join(directory, databaseFile + suffix));
  },
  'a WAL without a database': (directory) => writeFileSync(join(directory, `${databaseFile}-wal`), 'changes'),
  'a database under another name': (directory) =>
    makeDatabase(join(directory, 'daemon.sqlite'), 'CREATE TABLE tasks(id INTEGER);'),
  // Without a database of its own, a directory has to be empty.
  'settings without a database': (directory) => writeFileSync(join(directory, 'config.yaml'), 'gateway: {}\n'),
  'an empty file under another name': (directory) => writeFileSync(join(directory, 'notes'), ''),
  'a hidden file': (directory) => writeFileSync(join(directory, '.settings'), 'a'),
  'a directory': (directory) => mkdirSync(join(directory, 'context')),
  'a link to a directory': (directory, elsewhere) => symlinkSync(elsewhere, join(directory, 'context')),
  'a dangling link under another name': (directory, elsewhere) =>
    symlinkSync(join(elsewhere, 'missing'), join(directory, 'context')),
  'a copy of a journal under another name': async (directory, elsewhere) =>
    copyFileSync(await makeJournal(elsewhere), join(directory, `${databaseFile}.bak`)),
  'a lock without a database': (directory) => writeFileSync(join(directory, 'scheduler.lock'), ''),
  'a file named like a creation': (directory) => writeFileSync(join(directory, '.create-1'), ''),
  'a link named like a creation': (directory, elsewhere) =>
    symlinkSync(elsewhere, join(directory, '.create-1')),
  'other files in a directory named like a creation': (directory) => {
    mkdirSync(join(directory, '.create-1'));
    writeFileSync(join(directory, '.create-1', 'notes'), '');
  },
  // Links are refused even if they lead to a valid journal.
  'a symbolic link': async (directory, elsewhere) =>
    symlinkSync(await makeJournal(elsewhere), join(directory, databaseFile)),
  'a dangling link': (directory, elsewhere) =>
    symlinkSync(join(elsewhere, 'missing'), join(directory, databaseFile)),
  'a hard link': async (directory, elsewhere) =>
    linkSync(await makeJournal(elsewhere), join(directory, databaseFile)),
  'a linked WAL': async (directory, elsewhere) => {
    writeFileSync(join(elsewhere, 'target'), '');
    symlinkSync(join(elsewhere, 'target'), `${await makeJournal(directory)}-wal`);
  },
};

for (const [name, setup] of Object.entries(foreign)) {
  test(`refuses ${name} without a change`, async (t) => {
    const directory = privateDirectory(t);
    const elsewhere = privateDirectory(t);
    await setup(directory, elsewhere, t);
    const before = [contents(directory), contents(elsewhere)];
    await assert.rejects(open(directory), { code: 'storage' });
    await assert.rejects(open(directory), { code: 'storage' });
    assert.deepEqual([contents(directory), contents(elsewhere)], before);
  });
}

test('accepts only a private directory of its own', async (t) => {
  const root = temporaryDirectory(t);
  // The name must not be taken for a part of a URL, and a parent may be a link.
  const parent = join(root, '親 100% #1?a=b');
  mkdirSync(parent, { mode: 0o700 });
  symlinkSync(parent, join(root, 'alias'));
  const store = await open(join(root, 'alias', 'new', 'state'));
  t.after(() => store.close());
  await store.save(sampleDraft('task'), created);
  const direct = await open(join(parent, 'new', 'state'));
  t.after(() => direct.close());
  assert.equal((await direct.get('task')).id, 'task');

  symlinkSync(join(parent, 'new', 'state'), join(root, 'link'));
  await assert.rejects(open(join(root, 'link')), { code: 'directory' });
  await assert.rejects(open(''), { code: 'directory' });
  const readable = privateDirectory(t);
  chmodSync(readable, 0o755);
  await assert.rejects(open(readable), { code: 'directory' });
  assert.deepEqual(readdirSync(readable), []);
});

test('a look at an existing journal never creates one', async (t) => {
  const look = (directory: string) => openStore({ driver: 'sqlite', directory, existing: true });
  const root = temporaryDirectory(t);
  await assert.rejects(look(join(root, 'new', 'state')), { code: 'absent' });
  assert.deepEqual(readdirSync(root), []);

  const directory = privateDirectory(t);
  // What an interrupted creation has left is no journal either.
  mkdirSync(join(directory, '.create-1'));
  const before = contents(directory);
  await assert.rejects(look(directory), { code: 'absent' });
  assert.deepEqual(contents(directory), before);

  const first = await open(directory);
  await first.save(sampleDraft('task'), created);
  await first.close();
  const store = await look(directory);
  t.after(() => store.close());
  assert.equal((await store.get('task')).id, 'task');

  const other = privateDirectory(t);
  writeFileSync(join(other, 'config.yaml'), 'gateway: {}\n');
  await assert.rejects(look(other), { code: 'storage' });
  assert.deepEqual(readdirSync(other), ['config.yaml']);
});

test('processes that start together create one journal', async (t) => {
  const directory = join(temporaryDirectory(t), 'new', 'state');
  const processes = Array.from({ length: 8 }, () => startProcess(directory, 'create'));
  const exits = await Promise.all(processes.map((child) => once(child, 'exit')));
  assert.deepEqual(
    exits.map(([code]) => code),
    processes.map(() => 0),
  );
  const store = await open(directory);
  assert.equal((await store.list(9)).length, 1);
  await store.close();
  assert.deepEqual(readdirSync(directory), [databaseFile]);
});

test('files that were added later do not stop a restart', async (t) => {
  const directory = privateDirectory(t);
  const store = await open(directory);
  await store.save(sampleDraft('task'), created);
  await store.withLease(new AbortController().signal, () => Promise.resolve());
  await store.close();
  writeFileSync(join(directory, 'notes'), 'メモ');
  mkdirSync(join(directory, 'backup'));

  const again = await open(directory);
  t.after(() => again.close());
  assert.equal((await again.get('task')).id, 'task');
  assert.equal(readFileSync(join(directory, 'notes'), 'utf8'), 'メモ');
});

test('a restart keeps what is known about a pull request', async (t) => {
  const directory = privateDirectory(t);
  const store = await open(directory);
  const body = sampleTask({ id: 'draft', github: 'example/stock', pr_first: true });
  const accepted = await store.save(sampleDraft('draft', { body }), created);
  await store.save(sampleDraft('earlier'), created);
  const published = sampleTask({
    ...accepted.body,
    state: 'published',
    published_url: 'https://github.com/example/stock/pull/7',
    pr_head: 'c'.repeat(40),
    pr_status: 'open',
  });
  await store.save({ ...accepted, state: 'published', body: published }, created);
  await store.close();

  const again = await open(directory);
  t.after(() => again.close());
  const record = await again.get('draft');
  assert.deepEqual(record.body, published);
  const merged = sampleTask({ ...record.body, state: 'delivered', pr_status: 'merged' });
  await again.save({ ...record, state: 'delivered', body: merged }, created);
  assert.deepEqual((await again.get('draft')).body, merged);
  // A task without these fields stays without them.
  assert.deepEqual((await again.get('earlier')).body, sampleTask({ id: 'earlier' }));
});

test('an interrupted creation is completed or started again', async (t) => {
  const directory = privateDirectory(t);
  const staging = join(directory, '.create-1');
  mkdirSync(staging);
  makeDatabase(join(staging, databaseFile), 'CREATE TABLE tasks(id TEXT);');
  // It can end before the first file, and while SQLite keeps files of its own.
  mkdirSync(join(directory, '.create-0'));
  for (const suffix of ['-wal', '-shm', '-journal']) writeFileSync(join(staging, databaseFile + suffix), '');
  const path = await makeJournal(directory);

  // The process ended after it had given the final name.
  const linked = join(directory, '.create-2');
  mkdirSync(linked);
  linkSync(path, join(linked, databaseFile));
  await makeJournal(directory);
  assert.equal(lstatSync(path).nlink, 1);
  assert.deepEqual(readdirSync(linked), []);
});

test('a restart recovers an unfinished checkpoint', async (t) => {
  const from = privateDirectory(t);
  const to = privateDirectory(t);
  const running = await open(from);
  t.after(() => running.close());
  const data = randomBytes(256 * 1024);
  await running.save(sampleDraft('task'), created, [{ name: 'source', data }]);

  copyFileSync(join(from, `${databaseFile}-wal`), join(to, `${databaseFile}-wal`));
  const main = readFileSync(join(from, databaseFile));
  // The first page is already written and counts pages that exist only in the
  // WAL. The count is valid if the two change counters match.
  main.writeUInt32BE(4096, 28);
  main.copy(main, 92, 24, 28);
  writeFileSync(join(to, databaseFile), main);

  const store = await open(to);
  t.after(() => store.close());
  assert.deepEqual(Buffer.from(await store.object('task', 'source')), data);
});

test('only one scheduler runs, and a killed one leaves its tasks but not its lease', async (t) => {
  const directory = privateDirectory(t);
  const holder = startProcess(directory, 'hold');
  t.after(() => holder.kill('SIGKILL'));
  const exited = once(holder, 'exit');
  const [id]: unknown[] = await Promise.race([once(holder, 'message'), exited]);
  assert(typeof id === 'string', 'the process ended before it held the lease');
  const store = await open(directory);
  t.after(() => store.close());
  const { signal } = new AbortController();
  await assert.rejects(
    store.withLease(signal, () => Promise.resolve()),
    { code: 'lease' },
  );
  holder.kill('SIGKILL');
  await exited;

  const second = await open(directory);
  t.after(() => second.close());
  await store.withLease(signal, async () => {
    // Another connection of this process is excluded too, but it can still save.
    await assert.rejects(
      second.withLease(signal, () => Promise.resolve()),
      { code: 'lease' },
    );
    assert.deepEqual(await second.workset(9), { active: [id], queued: [], used: 1 });
    assert.equal(Buffer.from(await second.object(id, 'source')).toString(), '保存済み');
    await second.save(sampleDraft('next'), created);
  });
  await second.withLease(signal, () => Promise.resolve());
  assert.equal(store.shared, false);
});

test('tasks that were saved at the same time have an order of their own', async (t) => {
  const directory = privateDirectory(t);
  const path = await makeJournal(directory);
  const store = await open(directory);
  t.after(() => store.close());
  for (const id of ['b', 'd', 'a', 'c']) await store.save(sampleDraft(id), created);
  // A damaged body does not matter, because nobody reads it for the order.
  makeDatabase(path, "UPDATE tasks SET updated=5; UPDATE tasks SET updated=4,body='' WHERE id='d'");

  const found: string[] = [];
  for (let place: TaskPosition | undefined; ;) {
    place = (await store.positions(1, place)).at(0);
    if (place === undefined) break;
    found.push(place.id);
  }
  assert.deepEqual(found, ['c', 'b', 'a', 'd']);
  // The task at a place can have moved, or there never was one.
  assert.deepEqual(await store.positions(9, { updated: 5, id: 'aa' }), [
    { updated: 5, id: 'a' },
    { updated: 4, id: 'd' },
  ]);
  assert.deepEqual(await store.positions(9, { updated: 4, id: '' }), []);
  await assert.rejects(store.positions(-1), TypeError);
});

test('a damaged body is reported for its own task and never written over', async (t) => {
  const directory = privateDirectory(t);
  const path = await makeJournal(directory);
  const store = await open(directory);
  t.after(() => store.close());
  const broken = await store.save(sampleDraft('broken', { state: 'running' }), created);
  const healthy = await store.save(sampleDraft('healthy'), created);

  for (const body of ['', '{"id":"bro', '[]', 'null']) {
    makeDatabase(path, `UPDATE tasks SET body='${body}' WHERE id='broken'`);
    const damaged = { code: 'damaged', message: /タスク broken / };
    await assert.rejects(store.get('broken'), damaged);
    await assert.rejects(store.byKey(broken.key), damaged);
    await assert.rejects(store.save(sampleDraft('again', { key: broken.key }), created), damaged);

    const listed = await store.list(9);
    assert.deepEqual(
      listed.find(({ id }) => id === 'healthy'),
      healthy,
    );
    const entry = listed.find(({ id }) => id === 'broken');
    assert.ok(entry !== undefined && 'damaged' in entry);
    assert.deepEqual([listed.length, entry.state, entry.revision], [2, 'running', 1]);
    assert.deepEqual(await store.scan('', 9), [entry, healthy]);
    assert.deepEqual(await store.workset(1), { active: ['broken'], queued: ['healthy'], used: 1 });
    assert.deepEqual(await store.workset(1, ['broken']), { active: [], queued: ['healthy'], used: 0 });

    const db = new DatabaseSync(path);
    const kept = db.prepare("SELECT rev,body FROM tasks WHERE id='broken'").get();
    db.close();
    assert.deepEqual({ ...kept }, { rev: 1, body });
  }
});

test('damaged records of people are reported and never written over', async (t) => {
  const directory = privateDirectory(t);
  const path = await makeJournal(directory);
  const store = await open(directory);
  t.after(() => store.close());
  const { proposalRecords: records } = store;
  const record = sampleProposal('a'.repeat(24), 'user-1', 1);
  await records.keep(record);
  for (const body of ['', '[]', '{}', '{"proposal_records":{}}']) {
    makeDatabase(path, `UPDATE page_slots SET body='${body}'`);
    await assert.rejects(records.find([record.reference]), { code: 'damaged' });
    const other = sampleProposal(record.reference, 'user-2', 2);
    await assert.rejects(records.keep(other), { code: 'damaged' });

    const db = new DatabaseSync(path);
    const rows = db.prepare('SELECT rev,body FROM page_slots').all();
    db.close();
    assert.deepEqual(
      rows.map((row) => ({ ...row })),
      [{ rev: 1, body }],
    );
  }
});

test('rejects what cannot be stored', async (t) => {
  const store = await open(privateDirectory(t));
  t.after(() => store.close());
  await assert.rejects(store.save(sampleDraft(''), created), TypeError);
  await assert.rejects(store.save(sampleDraft('task', { revision: -1 }), created), TypeError);
  await assert.rejects(store.list(1.5), TypeError);
  const page = { key: 'short', revision: 0, body: { project: 'stock' } };
  await assert.rejects(store.save(sampleDraft('task'), created, [], page), TypeError);
  const large = { name: 'large', data: new Uint8Array(96 * 1024 * 1024 + 1) };
  await assert.rejects(store.save(sampleDraft('task'), created, [large]), { code: 'too_large' });
  await assert.rejects(store.save(sampleDraft('task', { revision: 1 }), created), { code: 'conflict' });
  assert.deepEqual(await store.list(9), []);

  const { proposalRecords: records } = store;
  const record = sampleProposal('a'.repeat(24), 'user-1', 1);
  const { by, reference } = record;
  for (const changes of [
    { reference: '' },
    { by: { ...by, id: '' } },
    { by: { ...by, source: '' } },
    { at: 1.5 },
  ]) {
    await assert.rejects(records.keep({ ...record, ...changes }), TypeError);
  }
  assert.deepEqual(await records.find([reference, '']), []);
});
