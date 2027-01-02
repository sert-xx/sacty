import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { readRegistry } from '@sacty/config/registry';
import { start } from './support.js';

const url = 'https://github.com/example/context.git';
const original = '# comment\r\nproviders: {}\r\nweb: { secret: NEVER_COPY }\r\n';
function fixture(t: TestContext) {
  const HOME = mkdtempSync(join(tmpdir(), 'sacty-migration-'));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  const root = join(HOME, '.sacty');
  mkdirSync(root);
  const file = join(root, 'config.yaml'),
    db = join(root, 'sacty.db');
  writeFileSync(file, original);
  const handle = new DatabaseSync(db);
  handle.exec(
    'CREATE TABLE projects (id TEXT PRIMARY KEY, definition TEXT NOT NULL, created_at TEXT, updated_at TEXT)',
  );
  handle
    .prepare('INSERT INTO projects(id,definition) VALUES (?,?)')
    .run(
      'app-id',
      JSON.stringify({ name: 'stock', context: { repo: url }, githubAccounts: { example: 'NEVER_COPY' } }),
    );
  handle.close();
  const run = (...args: string[]) => start(['migrate-v1', ...args], {}, { env: { HOME } });
  return { file, root, db, run, HOME };
}

test('CLI previews locally and atomically replaces the registry only on apply, preserving the original bytes once', async (t) => {
  const { file, db, root, run, HOME } = fixture(t);
  const initial = readFileSync(db);
  const preview = run();
  await preview.done;
  assert.match(preview.output, /stock/);
  assert.doesNotMatch(preview.output, /NEVER_COPY/);
  assert.equal(preview.opened.length, 0);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.equal(readdirSync(root).length, 2);
  const applied = run('--apply');
  await applied.done;
  assert.doesNotMatch(applied.output, /NEVER_COPY/);
  const result = await readRegistry({ env: { HOME }, state: '', settingsProjects: [] });
  assert.deepEqual(result.registrations, { stock: url });
  assert.deepEqual(result.faults, {});
  const backups = () => readdirSync(root).filter((n) => n.endsWith('.bak'));
  assert.equal(backups().length, 1);
  const backup = join(root, backups()[0]);
  assert.equal(readFileSync(backup, 'utf8'), original);
  for (const path of [file, backup]) assert.equal(statSync(path).mode & 0o777, 0o600);
  await run('--apply').done;
  assert.equal(backups().length, 1);
  assert.deepEqual(readFileSync(db), initial);
});

test('an unsupported configuration, missing DB, or link never replaces the original', async (t) => {
  const { file, db, root, run } = fixture(t);
  for (const yaml of ['providers: [', 'version: 1\nproviders: {}', 'unknown: NEVER_COPY']) {
    writeFileSync(file, yaml);
    await assert.rejects(run('--apply').done, /config.yaml/);
    assert.equal(readFileSync(file, 'utf8'), yaml);
  }
  const other = join(root, 'other.yaml');
  writeFileSync(other, original);
  rmSync(file);
  symlinkSync(other, file);
  await assert.rejects(run('--apply').done, /config.yaml/);
  rmSync(file);
  writeFileSync(file, original);
  rmSync(db);
  await assert.rejects(run('--apply').done, /sacty.db/);
  assert.equal(readFileSync(file, 'utf8'), original);
  assert.deepEqual(readdirSync(root).sort(), ['config.yaml', 'other.yaml']);
});

test('migration reads committed registrations still in the SQLite WAL without modifying the database', async (t) => {
  const { db, file, run } = fixture(t);
  const writer = new DatabaseSync(db);
  try {
    writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    const originalDb = readFileSync(db);
    writer
      .prepare('UPDATE projects SET definition = ? WHERE id = ?')
      .run(JSON.stringify({ name: 'warehouse', context: { repo: url } }), 'app-id');
    const wal = readFileSync(db + '-wal');
    const plan = run();
    await plan.done;
    assert.match(plan.output, /warehouse/);
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.deepEqual(readFileSync(db), originalDb);
    assert.deepEqual(readFileSync(db + '-wal'), wal);
  } finally {
    writer.close();
  }
});
