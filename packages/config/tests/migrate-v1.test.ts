import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrationPlan } from '../src/migrate-v1.js';

const repo = 'https://github.com/example/context.git';
const row = (id: string, name: string, context: unknown = { repo }) => ({
  id,
  definition: JSON.stringify({ name, context }),
});
test('fallback to stable ID, never drop a project or relax pinned context on conversion', () => {
  const good = row('p1', '開発');
  assert.match(migrationPlan([good], new Map()).yaml, /p1:/);
  for (const context of [
    undefined,
    null,
    { repo, path: 'sub' },
    { repo, ref: 'release' },
    { repo: 'https://user:FORBIDDEN@github.com/foo/bar' },
    { repo: '/tmp/local' },
  ]) {
    const bad = row('p2', 'team', context);
    assert.throws(
      () => migrationPlan([good, bad], new Map()),
      (e: Error) => e.message.includes('p2') && !e.message.includes('FORBIDDEN'),
    );
    const plan = migrationPlan(
      [good, bad],
      new Map([['p2', { name: 'team', url: 'https://github.com/example/config.git' }]]),
    );
    assert.match(plan.yaml, /team:/);
    assert.doesNotMatch(plan.yaml, /FORBIDDEN/);
  }
  assert.throws(() => migrationPlan([good], new Map([['typo', { name: 'ok', url: repo }]])), /ID/);
  assert.throws(() => migrationPlan([], new Map()), /空/);
  assert.throws(
    () =>
      migrationPlan(
        [row('p1', 'stock'), row('p2', 'stock', { repo: 'https://github.com/example/other' })],
        new Map(),
      ),
    /重複/,
  );
});

test('a legacy identifier cannot silently point at another project', () => {
  const rows = [row('app', 'web'), row('web', 'shop', { repo: 'https://github.com/example/shop.git' })];
  assert.match(migrationPlan(rows, new Map()).yaml, /app: https:\/\/github.com\/example\/context.git/);
  assert.throws(() => migrationPlan(rows, new Map([['app', { name: 'web', url: repo }]])), /旧 ID/);
  const { summary } = migrationPlan(
    [row('a', 'test', { repo, path: 'dir', ref: 'v1' })],
    new Map([['a', { name: 'example', url: repo }]]),
  );
  assert.match(summary.join(' '), /ref \/ path/);
});
