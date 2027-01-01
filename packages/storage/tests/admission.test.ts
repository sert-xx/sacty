import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ServerDriver } from '../src/server/address.js';
import {
  initialize,
  isInterrupted,
  recognize,
  requireJournal,
  type Relation,
} from '../src/server/admission.js';
import { definitions, markerProduct, markerTable, schemaVersion } from '../src/server/schema.js';
import { drive, type Row } from '../src/sql.js';

const drivers: ServerDriver[] = ['postgres', 'mysql'];

function relation(name: string, changes: Partial<Relation> = {}): Relation {
  return { schema: 'public', name, comment: '', table: true, ...changes };
}

test('recognizes only an empty database or one marker in the schema in use', () => {
  const marker = relation(markerTable);
  const tasks = relation('tasks');
  assert.deepEqual(recognize('public', []), new Set());
  assert.deepEqual(
    recognize('public', [marker, tasks, relation('daily', { schema: 'reports' })]),
    new Set([markerTable, 'tasks']),
  );
  const refused: Record<string, Relation[]> = {
    'same names without a marker': [tasks, relation('scheduler')],
    'another product': [relation('notes')],
    'only a view': [relation('summary', { table: false })],
    'a table in another schema': [relation('tasks', { schema: 'other' })],
    'the marker in another schema': [relation(markerTable, { schema: 'other' })],
    'two markers': [marker, relation(markerTable, { schema: 'other' })],
    'a view as the marker': [relation(markerTable, { table: false })],
  };
  for (const [name, relations] of Object.entries(refused)) {
    assert.throws(() => recognize('public', relations), { code: 'storage' }, name);
  }
  const ours = { comment: markerProduct };
  assert.equal(isInterrupted([relation(markerTable, ours), relation('tasks', ours)]), true);
  assert.equal(isInterrupted([relation(markerTable, ours), relation('notes')]), false);
});

test('the marker is created first and confirmed last', () => {
  for (const driver of drivers) {
    const all = definitions[driver];
    assert.equal(all[0].table, markerTable);
    assert.match(all[all.length - 1].sql, new RegExp(`^INSERT INTO ${markerTable}`));
    for (const { table, sql } of all) {
      if (table === undefined) continue;
      assert.ok(sql.startsWith(`CREATE TABLE ${table} (`), sql);
      // Without the comment, an interrupted first start could not resume.
      if (driver === 'mysql') assert.ok(sql.endsWith(` COMMENT='${markerProduct}'`), sql);
    }
  }
});

interface Existing {
  relations: Relation[];
  product?: string;
  version?: number;
}

/** Runs a start against prepared answers and collects the statements that change something. */
function start(
  driver: ServerDriver,
  existing: Existing,
  changes: string[] = [],
  script = initialize,
): string[] {
  const { relations, product, version } = existing;
  const answer = (sql: string): Row[] => {
    if (sql.includes('AS schema_name') && !sql.includes('relation_name')) return [{ schema_name: 'public' }];
    if (sql.includes('relation_name')) {
      return relations.map(({ schema, name, comment, table }) => {
        return { schema_name: schema, relation_name: name, note: comment, is_table: table ? 1 : 0 };
      });
    }
    if (sql.startsWith('SELECT product')) return product === undefined ? [] : [{ product }];
    if (sql.startsWith('SELECT schema_version'))
      return version === undefined ? [] : [{ schema_version: version }];
    if (sql.startsWith('SELECT GET_LOCK')) return [{ acquired: 1 }];
    if (/^(CREATE|INSERT)/.test(sql)) changes.push(sql);
    return [];
  };
  assert.equal(
    drive(script(driver), ({ sql }) => ({ rows: answer(sql), changes: 0 })),
    'public',
  );
  return changes;
}

const complete = (comment: string): Relation[] =>
  definitions.postgres.flatMap(({ table }) => (table === undefined ? [] : [relation(table, { comment })]));

test('creates everything once, and nothing in a journal of this version', () => {
  for (const driver of drivers) {
    assert.deepEqual(
      start(driver, { relations: [] }),
      definitions[driver].map(({ sql }) => sql),
    );
    const existing = { relations: complete(markerProduct), product: markerProduct, version: schemaVersion };
    assert.deepEqual(start(driver, existing), []);
  }
});

test('a look at an existing journal never creates or completes one', () => {
  const relations = complete(markerProduct);
  for (const driver of drivers) {
    const existing = { relations, product: markerProduct, version: schemaVersion };
    assert.deepEqual(start(driver, existing, [], requireJournal), []);
    for (const [found, code] of [
      [[], 'absent'],
      [relations.slice(0, 3), 'absent'],
      [[relation('notes')], 'storage'],
    ] as const) {
      const changes: string[] = [];
      assert.throws(() => start(driver, { relations: [...found] }, changes, requireJournal), { code });
      assert.deepEqual(changes, []);
    }
  }
});

test('MySQL completes its own interrupted start', () => {
  const relations = complete(markerProduct).slice(0, 3);
  const existing = new Set(relations.map(({ name }) => name));
  assert.deepEqual(
    start('mysql', { relations }),
    definitions.mysql.filter(({ table }) => table === undefined || !existing.has(table)).map(({ sql }) => sql),
  );
});

test('refuses every other journal before the first change', () => {
  const relations = complete('');
  const cases: Existing[] = [
    { relations },
    { relations, product: 'other', version: schemaVersion },
    { relations, product: markerProduct },
    { relations, product: markerProduct, version: schemaVersion - 1 },
    { relations, product: markerProduct, version: schemaVersion + 1 },
    { relations: relations.slice(1), product: markerProduct, version: schemaVersion },
    { relations: relations.slice(0, -1), product: markerProduct, version: schemaVersion },
  ];
  for (const driver of drivers) {
    for (const existing of cases) {
      const changes: string[] = [];
      assert.throws(() => start(driver, existing, changes), { code: 'storage' });
      assert.deepEqual(changes, []);
    }
  }
});
