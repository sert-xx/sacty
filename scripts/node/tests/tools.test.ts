import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../bundle.js';

interface Manifest {
  name: string;
  devDependencies: Record<string, string>;
}

interface Lock {
  name: string;
  packages: Record<string, Partial<Manifest>>;
}

const read = (name: string): unknown => JSON.parse(readFileSync(path.join(root, name), 'utf8'));
const tools = read('.tools/web/package.json') as Manifest;

test('開発用 Web ツールの名前と依存が、固定した一覧と一致する', () => {
  const lock = read('.tools/web/package-lock.json') as Lock;
  const { name, devDependencies } = tools;
  assert.equal(name, 'sacty-web-checks');
  assert.equal(lock.name, name);
  assert.deepEqual(lock.packages[''], { name, devDependencies });
});

// make check と make web-check で、整形や lint の結果が分かれないようにする。
test('開発用 Web ツールは、製品と同じ版の整形と lint を使う', () => {
  const product = read('package.json') as Manifest;
  for (const name of ['@eslint/js', 'eslint', 'prettier']) {
    assert.ok(tools.devDependencies[name], name);
    assert.equal(tools.devDependencies[name], product.devDependencies[name], name);
  }
});
