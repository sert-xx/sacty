import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { describeFailure } from '@sacty/application/errors';

import { resolvePaths } from '../src/paths.js';

const home = { HOME: '/home/example' };

test('without a selection, the settings are local and the journal is in the home directory', () => {
  const state = '/home/example/.sacty-v2';
  const expected = { config: resolve('sacty-v2.yaml'), optionalConfig: true, state };
  assert.deepEqual(resolvePaths({}, home), expected);
  assert.deepEqual(resolvePaths({ config: '', state: '', driver: '', dsn: '' }, home), expected);
  // Only the default place may be empty.
  assert.deepEqual(resolvePaths({ config: '/srv/other.yaml' }, home), { config: '/srv/other.yaml', state });
});

test('an option replaces the environment, which replaces the default', () => {
  const env = { ...home, SACTY_V2_STATE: 'from-environment' };
  assert.equal(resolvePaths({}, env).state, resolve('from-environment'));
  assert.equal(resolvePaths({ state: 'from-option' }, env).state, resolve('from-option'));
});

test('a missing home directory never selects the working directory', () => {
  assert.equal(resolvePaths({}, {}).state, '');
  assert.equal(resolvePaths({}, { HOME: '' }).state, '');
  assert.equal(resolvePaths({ state: '/srv/state' }, {}).state, '/srv/state');
});

test('the database is selected as a whole', () => {
  const env = { ...home, SACTY_V2_DB_DRIVER: 'mysql', SACTY_V2_DSN_REF: 'env:DATABASE' };
  assert.deepEqual(resolvePaths({}, env).database, { driver: 'mysql', dsn: 'env:DATABASE' });
  assert.deepEqual(resolvePaths({ driver: 'postgres', dsn: 'env:OTHER' }, env).database, {
    driver: 'postgres',
    dsn: 'env:OTHER',
  });
  assert.deepEqual(resolvePaths({ driver: 'sqlite' }, home).database, { driver: 'sqlite', dsn: '' });
  assert.equal('database' in resolvePaths({}, home), false);
});

test('an incomplete database or a literal connection string is refused without repeating it', () => {
  for (const options of [
    { driver: 'postgres' },
    { dsn: 'env:DATABASE' },
    { driver: 'other', dsn: 'env:DATABASE' },
    { driver: 'postgres', dsn: 'postgres://user:synthetic@db/app' },
  ]) {
    assert.throws(
      () => resolvePaths(options, home),
      (error) => {
        const { kind, message } = describeFailure(error);
        assert.equal(kind, 'invalid');
        assert.match(message, /保存先に/);
        return !message.includes('synthetic');
      },
    );
  }
});

test('the retired storage of settings in a database is refused', () => {
  assert.throws(
    () => resolvePaths({}, { ...home, SACTY_V2_SETTINGS: 'database' }),
    (error) => /YAML/.test(describeFailure(error).message),
  );
});
