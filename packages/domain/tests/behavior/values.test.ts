import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalJson } from '@sacty/contracts/json';

import { canWatch, measuredChanges, movedSince } from '../../src/behavior/values.js';
import { failed, measured } from './support.js';

const nested = '/items/0/x~1y~0z';
const run = measured(
  '{"empty":[{}],"items":[{"x/y~z":0}],"prior":null,"unrelated":0}',
  '{"empty":[{}],"id":9007199254740991,"items":[{"x/y~z":-1}],"unrelated":1}',
);
const inconclusive = [undefined, 'unknown', 'unstable_base', 'skipped', 'no_input'] as const;

test('only real leaf values can be watched', () => {
  assert.ok(canWatch(run, [nested, '/prior', '/id', '/empty/0']));
  for (const keys of [
    ['/items'],
    ['/items/00/x~1y~0z'],
    ['/items/0/x/y~z'],
    ['/id', '/id'],
    ['/id', '/no'],
    [''],
    ['/constructor'],
  ]) {
    assert.ok(!canWatch(run, keys), keys.join());
  }
  for (const status of inconclusive) assert.ok(!canWatch({ ...run, status }, ['/id']), status);
  assert.ok(!canWatch(undefined, ['/id']));
});

test('a name that cannot be shown safely is not watched', () => {
  const odd = measured('{}', canonicalJson({ 'a\u0001b': 1, 'a\u202eb': 1, safe: 1 }));
  assert.ok(canWatch(odd, ['/safe']));
  for (const key of ['/a\u0001b', '/a\u202eb']) assert.ok(!canWatch(odd, ['/safe', key]));
});

test('a field can have the name of a built-in property', () => {
  const odd = measured('{"__proto__":1}', '{"__proto__":2}');
  assert.ok(canWatch(odd, ['/__proto__']));
  assert.deepEqual(measuredChanges(odd), [{ path: '$["__proto__"]', before: '1', after: '2' }]);
});

test('a fix is followed by its own values', () => {
  // The candidate changed ok on purpose and broke qty.
  const broken = measured('{"ok":false,"qty":0}', '{"ok":true,"qty":-1}');
  const tied = measured('{"a":1,"b":1}', '{"a":1,"b":1}');
  const cases: [string, typeof run, string, string[] | undefined, boolean][] = [
    ['unrelated value only', run, '{"items":[{"x/y~z":-1}],"unrelated":2}', [nested], false],
    ['a missing field is not evidence', run, '{"unrelated":2}', [nested], false],
    ['the value moved', run, '{"items":[{"x/y~z":0}],"unrelated":1}', [nested], true],
    ['another problem remains', run, '{"items":[{"x/y~z":0}],"unrelated":1}', [nested, '/unrelated'], false],
    ['neighboring numbers differ', run, '{"id":9007199254740990}', ['/id'], true],
    ['null is not absent', run, '{"prior":null}', ['/prior'], true],
    ['no selection needs every difference', run, '{"items":[{"x/y~z":0}],"unrelated":1}', undefined, false],

    ['resolved with the intended difference kept', broken, '{"ok":true,"qty":0}', ['/qty'], true],
    ['masked by an unrelated field', broken, '{"extra":1,"ok":true,"qty":-1}', ['/qty'], false],
    ['deleted instead of fixed', broken, '{"ok":true}', ['/qty'], false],
    ['one of two problems remains', broken, '{"ok":true,"qty":0}', ['/qty', '/ok'], false],
    ['both problems moved', broken, '{"ok":false,"qty":0}', ['/qty', '/ok'], true],
    ['no selection and both moved', broken, '{"ok":false,"qty":0}', [], true],
    ['exact recurrence', broken, '{"ok":true,"qty":-1}', ['/qty'], false],

    ['a tie without selection needs every field', tied, '{"a":2,"b":1}', undefined, false],
    ['every field of a tie moved', tied, '{"a":2,"b":2}', undefined, true],
  ];
  for (const [name, old, after, watch, moved] of cases) {
    const now = measured('{}', after);
    assert.equal(movedSince(now, old, watch), moved, name);
    for (const status of inconclusive)
      assert.ok(!movedSince({ ...now, status }, old, watch), `${name}: ${status}`);
    assert.ok(!movedSince(now, { ...old, after: failed('timeout') }, watch), name);
  }
});

test('differences are exact and ordered', () => {
  const edited = measured(
    '{"a.b":[9007199254740991,null],"same":[1],"x":{},"y":2}',
    '{"a.b":[9007199254740990],"same":[1],"x":null,"y":3,"z":{"n":1}}',
  );
  assert.deepEqual(measuredChanges(edited), [
    { path: '$["a.b"][0]', before: '9007199254740991', after: '9007199254740990' },
    { path: '$["a.b"][1]', before: 'null' },
    { path: '$["x"]', before: '{}', after: 'null' },
    { path: '$["y"]', before: '2', after: '3' },
    { path: '$["z"]', after: '{"n":1}' },
  ]);
  for (const status of [...inconclusive, 'same'] as const) {
    assert.deepEqual(measuredChanges({ ...edited, status }), []);
  }
  assert.deepEqual(measuredChanges({ ...edited, before: undefined }), []);
});

test('the positions of a long list stay in numeric order', () => {
  const list = Array.from({ length: 12 }, () => 0);
  const paths = measuredChanges(
    measured(
      canonicalJson({ list }),
      canonicalJson({ list: list.map((_, i) => (i === 2 || i === 10 ? 1 : 0)) }),
    ),
  ).map(({ path }) => path);
  assert.deepEqual(paths, ['$["list"][2]', '$["list"][10]']);
});

test('a list and an object are different as a whole', () => {
  assert.deepEqual(measuredChanges(measured('{"a":[1]}', '{"a":{"0":1}}')), [
    { path: '$["a"]', before: '[1]', after: '{"0":1}' },
  ]);
});
