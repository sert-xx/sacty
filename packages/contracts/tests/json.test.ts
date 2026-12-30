import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalJson, parseJson } from '../src/json.js';

const nested = (depth: number): string => '['.repeat(depth) + ']'.repeat(depth);

test('parseJson returns the values of a valid document', () => {
  const text = ' {"a":[1,-2.5,1e3,0.1E-2,true,false,null],"b":{"a":"日本語"},"c":""}\n';
  assert.deepEqual(parseJson(text), {
    a: [1, -2.5, 1000, 0.001, true, false, null],
    b: { a: '日本語' },
    c: '',
  });
  assert.equal(parseJson('0'), 0);
  assert.equal(parseJson('"x"'), 'x');
});

test('parseJson rejects malformed text and trailing values', () => {
  const bad = ['', ' ', '{', '{}{}', '1 2', '[1,]', "{'a':1}", '01', '+1', '.5', 'NaN', '\ufeff{}'];
  for (const text of bad) assert.throws(() => parseJson(text), /形式が不正/, JSON.stringify(text));
});

test('parseJson does not repeat the input in an error', () => {
  for (const text of ['{"token":secret-value}', '{"secret-value":1,"secret-value":2}']) {
    assert.throws(
      () => parseJson(text),
      (error) => error instanceof Error && !String(error.stack).includes('secret-value'),
    );
  }
});

test('parseJson rejects a repeated field at any level', () => {
  const bad = [
    '{"a":1,"a":1}',
    '{"a" : 1 , "b":[{}], "a"\n:2}',
    '[{"b":{"a":{"c":1},"a":null}}]',
    '{"a":1,"\\u0061":2}',
    '{"\\"":1,"\\u0022":2}',
    '{"":1,"":2}',
    '{"__proto__":1,"__proto__":2}',
  ];
  for (const text of bad) assert.throws(() => parseJson(text), /重複/, text);
});

test('parseJson accepts equal names in different objects and names that differ by case', () => {
  for (const text of [
    '{"a":{"a":{"a":"a"}},"b":["a","a"]}',
    '[{"a":1},{"a":1}]',
    '{"Makefile":1,"makefile":2}',
    '{"constructor":1,"toString":2}',
  ]) {
    assert.deepEqual(parseJson(text), JSON.parse(text));
  }
});

test('parseJson does not take string content for structure', () => {
  assert.deepEqual(parseJson('{"a":"\\"}:{[,","b":"\\\\","c":"\\\\\\":1e999","d":["a:",{"a":1}]}'), {
    a: '"}:{[,',
    b: '\\',
    c: '\\":1e999',
    d: ['a:', { a: 1 }],
  });
});

test('parseJson rejects numbers that cannot be held exactly enough', () => {
  assert.deepEqual(parseJson('[9007199254740991,-9007199254740991]'), [
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
  ]);
  for (const text of ['1e999', '[-1e999]', '9007199254740992', '{"a":-9007199254740993}', '1e20']) {
    assert.throws(() => parseJson(text), /数値/, text);
  }
});

test('parseJson rejects unpaired surrogates, escaped or not', () => {
  assert.equal(parseJson('"\\ud83d\\ude00"'), '😀');
  assert.equal(parseJson('"😀"'), '😀');
  for (const text of ['"\\ud800"', '"\ud800"', '["\\ude00\\ud83d"]', '{"\\udfff":1}']) {
    assert.throws(() => parseJson(text), /不正な文字/, JSON.stringify(text));
  }
});

test('both directions share one nesting limit', () => {
  const deepest = parseJson(nested(48));
  assert.equal(canonicalJson(deepest), nested(48));
  assert.throws(() => canonicalJson([deepest]), /深すぎ/);
  assert.throws(() => parseJson(nested(49)), /深すぎ/);
  assert.throws(() => parseJson(nested(1_000_000)), /深すぎ/);
});

test('canonicalJson gives equal data equal text', () => {
  const text = '{"B":1,"a":[{"x":null,"y":-0.5}],"b":"<\\n\\">","é":true}';
  assert.equal(canonicalJson({ é: true, b: '<\n">', a: [{ y: -0.5, x: null }], B: 1 }), text);
  assert.equal(canonicalJson(parseJson(text)), text);
  assert.equal(canonicalJson({ 10: 'a', 9: 'b' }), '{"10":"a","9":"b"}');
  assert.equal(canonicalJson(-0), '0');
  assert.equal(canonicalJson({}), '{}');
  assert.equal(canonicalJson([]), '[]');
});

test('canonicalJson keeps the order of an array', () => {
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('canonicalJson treats an undefined field as absent', () => {
  assert.equal(canonicalJson({ a: undefined, b: 1, c: undefined }), '{"b":1}');
  assert.notEqual(canonicalJson({ a: null }), canonicalJson({}));
});

test('canonicalJson rejects values that JSON would drop or change', () => {
  class Item {
    readonly a = 1;
  }
  const values: unknown[] = [
    undefined,
    [undefined],
    new Array<number>(2),
    () => 1,
    Symbol('a'),
    1n,
    new Date(0),
    new Map([['a', 1]]),
    new Uint8Array([1]),
    new Item(),
    Object.create({ a: 1 }),
  ];
  for (const value of values) assert.throws(() => canonicalJson({ value: [value] }), /表せない値/);
  for (const value of [NaN, Infinity, -Infinity, 2 ** 53]) {
    assert.throws(() => canonicalJson([value]), /数値/);
  }
  for (const value of ['\ud800', { '\udc00': 1 }]) {
    assert.throws(() => canonicalJson(value), /不正な文字/);
  }
});

test('canonicalJson stops on a cycle but accepts a shared value', () => {
  const cycle: unknown[] = [];
  cycle.push({ cycle });
  assert.throws(() => canonicalJson(cycle), /深すぎ/);
  const shared = { a: 1 };
  assert.equal(canonicalJson([shared, shared]), '[{"a":1},{"a":1}]');
});

test('a field named like a prototype member stays plain data', () => {
  const text = '{"__proto__":{"admin":true},"constructor":1}';
  const value = parseJson(text);
  assert.ok(typeof value === 'object' && value !== null);
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal('admin' in value, false);
  assert.equal(canonicalJson(value), text);

  const bare: unknown = Object.assign(Object.create(null), { b: 1, a: 2 });
  assert.equal(canonicalJson(bare), '{"a":2,"b":1}');
});

test('large documents survive a round trip', () => {
  const value = {
    escaped: '\\"'.repeat(500_000),
    list: Array.from({ length: 200_000 }, (_, i) => i),
    plain: 'a'.repeat(5_000_000),
    record: Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, i])),
  };
  const text = canonicalJson(value);
  assert.ok(canonicalJson(parseJson(text)) === text);
});
