import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parse, rejects, sample } from './support.js';

const environment = (fields: string): string => `${sample}environments:\n  web: {${fields}}\n`;

test('an environment can have an image for each backend', () => {
  const fields = [
    'image: worker:web',
    'images: {local: registry.example.com/web:1}',
    "tools: {node: 24, python: 3.10, git: ''}",
    'selectable_checks: [[unit], [unit, --slow]]',
  ];
  assert.deepEqual(parse(environment(fields.join(', '))).environments, {
    web: {
      image: 'worker:web',
      images: { local: 'registry.example.com/web:1' },
      // A version is kept as it was written.
      tools: { node: '24', python: '3.10', git: '' },
      selectable_checks: [['unit'], ['unit', '--slow']],
    },
  });

  const only = parse(environment('images: {local: worker:web}')).environments?.['web'];
  assert.deepEqual(only, { image: '', images: { local: 'worker:web' } });
  // Without a statement, the tools are unknown. An empty statement says that there are none.
  assert.equal(parse(environment('image: worker, tools:')).environments?.['web']?.tools, undefined);
  assert.deepEqual(parse(environment('image: worker, tools: {}')).environments?.['web']?.tools, {});
});

test('an image needs a registered backend and a valid name', () => {
  rejects(environment('description: 画面'), /environments\.web: image か、.*images/);
  rejects(environment('image: worker, images: {other: worker}'), /images\.other は未登録の実行先/);
  rejects(environment('image: worker, images: {constructor: worker}'), /images\.constructor は未登録/);
  rejects(environment("image: worker, images: {local: 'env -i'}"), /images\.local のイメージ名/);
  rejects(environment("image: worker, images: {local: ''}"), /images\.local のイメージ名/);
  rejects(environment("image: 'env -i', images: {local: worker}"), /image のイメージ名/);
});

test('a statement about a tool is short text', () => {
  rejects(environment('image: worker, tools: {node: "24\\n25"}'), /tools\.node/);
  rejects(environment(`image: worker, tools: {node: ${'1'.repeat(101)}}`), /tools\.node/);
  rejects(environment('image: worker, tools: {node: [24]}'), /tools\.node には文字列/);
  rejects(environment('image: worker, tools: {"bad name": 1}'), /tools に不正な名前/);
});

test('a check to select is a command that does not run anyway', () => {
  const offer = (checks: string, others = ''): string =>
    environment(`image: worker${others}, selectable_checks: [${checks}]`);
  const many = Array.from({ length: 9 }, (_, index) => `[unit, "${index}"]`).join();
  assert.equal(parse(offer(many)).environments?.['web']?.selectable_checks?.length, 9);

  rejects(offer('[]'), /検証コマンド/);
  for (const text of [
    offer('[unit], [unit]'),
    offer('[lint]', ', checks: [[lint]]'),
    offer('[ui]', ', checks: [[lint]], checks_on_change: [{paths: [src], command: [ui]}]'),
  ]) {
    rejects(text, /selectable_checks の検証が重複/);
  }
});
