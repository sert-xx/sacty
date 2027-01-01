import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requestText, validateNewInput } from '../../src/input.js';

const id = '0123456789abcdef0123456789abcdef';
const typed = { project: 'stock', title: '残数の下限' };
const preview = 'c'.repeat(64);

test('a request keeps every stated choice', () => {
  const input = {
    project: 'stock',
    title: '残数の下限',
    request: '残数を 0 未満にしない\n通常の出庫は変えない',
    criteria: ['空なら 0 件を返す'],
    mode: 'quick',
    context: 'app',
    backend: 'local',
    environment: 'node-24',
    lenses: ['acceptance', 'scope'],
    from: [`${id}@3`],
    allowed_paths: ['src', 'test/stock.test.mjs'],
    target: 'web',
    preview,
    recipients: [
      { provider: 'codex', auth: 'subscription' },
      { provider: 'claude', auth: 'bedrock' },
    ],
  };
  assert.deepEqual(validateNewInput(input), input);
  // Unlike other lists, an empty one is a statement: no AI was shown.
  assert.deepEqual(validateNewInput({ ...typed, recipients: [] }), { ...typed, recipients: [] });
});

test('an unstated choice disappears instead of becoming a value', () => {
  const form = {
    ...typed,
    request: ' ',
    criteria: [],
    mode: '',
    context: '',
    backend: '',
    environment: undefined,
    lenses: [],
    from: [],
    issue: 0,
    allowed_paths: [],
    target: '',
    issue_url: '',
    preview: '',
  };
  const input = validateNewInput(form);
  assert.deepEqual(input, typed);
  assert.deepEqual(Object.keys(input).sort(), ['project', 'title']);
});

test('the check trims a copy and leaves the original alone', () => {
  const original = Object.freeze({
    ...typed,
    title: ' 残数の下限 ',
    request: '\n本文\n',
    criteria: Object.freeze([' 一 ']),
    allowed_paths: Object.freeze(['src']),
  });
  const input = validateNewInput(original);
  assert.deepEqual(input, { ...typed, request: '本文', criteria: ['一'], allowed_paths: ['src'] });
  assert.notEqual(input.allowed_paths, original.allowed_paths);
  assert.equal(original.title, ' 残数の下限 ');
});

test('nobody can state a creator, a command or a result', () => {
  for (const field of [
    'created_by',
    'creator',
    'issue_author',
    'checks',
    'command',
    'image',
    'demo',
    'state',
    'study',
    'key',
  ]) {
    assert.throws(
      () => validateNewInput({ ...typed, [field]: 'x' }),
      /依頼者や実行するコマンドは指定できません/,
      field,
    );
  }
  const hidden: unknown = JSON.parse('{"project":"stock","title":"a","__proto__":{}}');
  assert.throws(() => validateNewInput(hidden), /項目と値/);
});

test('an issue excludes a typed request', () => {
  assert.deepEqual(validateNewInput({ project: 'stock', issue: 12 }), { project: 'stock', issue: 12 });
  const criteria = ['依頼者が指定した条件'];
  assert.deepEqual(validateNewInput({ project: 'stock', issue: 12, criteria }).criteria, criteria);
  for (const extra of [{ title: '題名' }, { request: '本文' }, { title: ' ' }]) {
    assert.throws(() => validateNewInput({ project: 'stock', issue: 12, ...extra }), /同時に指定できません/);
  }
  for (const issue of [-1, 2 ** 31]) {
    assert.throws(() => validateNewInput({ project: 'stock', issue }), /Issue 番号/);
  }
  for (const issue of [1.5, '12', null]) {
    assert.throws(() => validateNewInput({ project: 'stock', issue }), /項目と値/);
  }
});

test('the address of an issue stands for its number', () => {
  const issue_url = 'https://github.com/example/warehouse/issues/42';
  const input = { project: 'stock', target: 'web', issue_url, preview };
  assert.deepEqual(validateNewInput(input), input);
  assert.deepEqual(validateNewInput({ project: 'stock', issue: 0, issue_url: ` ${issue_url}\n` }), {
    project: 'stock',
    issue_url,
  });
  for (const extra of [{ title: '題名' }, { request: '本文' }]) {
    assert.throws(() => validateNewInput({ ...input, ...extra }), /同時に指定できません/);
  }
  assert.throws(() => validateNewInput({ ...input, issue: 42 }), /一方だけ/);
  assert.throws(() => validateNewInput({ ...input, issue_url: `${issue_url}/` }), /Issue の URL/);
});

test('each wrong choice gets its own explanation', () => {
  const cases: [object, RegExp][] = [
    [{ project: '' }, /プロジェクト/],
    [{ project: '../stock' }, /プロジェクト/],
    [{ title: '' }, /タイトル/],
    [{ title: '改\n行' }, /タイトル/],
    [{ title: '長'.repeat(181) }, /タイトル/],
    [{ request: '長'.repeat(16_001) }, /16,000文字/],
    [{ request: 'a\0b' }, /本文/],
    [{ request: 'a\ud800' }, /本文/],
    [{ criteria: ['一', ' 一 '] }, /重複のない/],
    [{ criteria: ['一', '二', '三', '四', '五', '六'] }, /1〜5件/],
    [{ mode: 'unsupported' }, /進め方は ask、/],
    [{ context: 'a b' }, /規約/],
    [{ backend: '/dev/null' }, /実行先/],
    [{ environment: '-image' }, /作業環境/],
    [{ target: '../web' }, /作業対象/],
    [{ preview: 'c'.repeat(63) }, /確認値/],
    [{ recipients: [{ provider: 'other', auth: 'api-key' }] }, /AI の送信先/],
    [{ recipients: [{ provider: 'codex', auth: '' }] }, /AI の送信先/],
    [{ recipients: [{ provider: 'codex' }] }, /項目と値/],
    [{ recipients: [{ provider: 'codex', auth: 'api-key', secret: 'x' }] }, /項目と値/],
    [{ lenses: ['scope'] }, /必須/],
    [{ lenses: ['acceptance', 'acceptance'] }, /重複なく/],
    [{ from: [id] }, /ID@版/],
    [{ from: [`${id}@0`] }, /ID@版/],
    [{ from: [`${id}@1`, `${id}@1`] }, /複数回/],
    [{ allowed_paths: ['../src'] }, /相対パス/],
    [{ allowed_paths: ['src/'] }, /相対パス/],
    [{ allowed_paths: ['.env'] }, /相対パス/],
    [{ allowed_paths: ['src', 'src'] }, /重複なく/],
    [{ allowed_paths: Array.from({ length: 65 }, (_, i) => `src/${i}`) }, /64件/],
  ];
  for (const [change, expected] of cases) {
    const label = JSON.stringify(change).slice(0, 80);
    assert.throws(() => validateNewInput({ ...typed, ...change }), expected, label);
  }
  for (const bad of [undefined, null, [], 'stock', {}, { title: 'a' }, { ...typed, criteria: '一' }]) {
    assert.throws(() => validateNewInput(bad), /項目と値/);
  }
});

test('the text of an issue has the same limits as a typed one', () => {
  assert.deepEqual(requestText(' 題名 ', ''), { title: '題名', request: '' });
  assert.throws(() => requestText('', '本文'), /タイトル/);
  assert.throws(() => requestText('題名', 'x'.repeat(16_001)), /16,000文字/);
  assert.equal(requestText('😀'.repeat(180), '').title.length, 360);
});
