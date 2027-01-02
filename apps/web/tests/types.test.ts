import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type * as contract from '@sacty/contracts/task';
import { lookup } from '@/lib/lookup';
import type { Attempt, BehaviorRun, ContextLayer, Detail, Task, Verification } from '@/lib/types';

type Fits<Value extends Shape, Shape> = Value;
type Without<Value, Key extends PropertyKey> = Extract<keyof Value, Key> extends never ? true : false;
type Holds<Fact extends true> = Fact;

/** 画面で使わない、照合用の値と実行環境の指定。名前が変わったときも、ここで気付けるようにする。 */
type Internal = Fits<
  | 'workspace'
  | 'pin_digest'
  | 'source_digest'
  | 'manifest_digest'
  | 'originals'
  | 'check_seal'
  | 'observation_seal',
  keyof contract.Task
>;

/** 型検査だけで確かめる。サーバーの応答を画面の型で読め、内部の値は画面の型から読めない。 */
export type Guarantees = [
  Fits<contract.Detail, Detail>,
  Holds<Without<Task, Internal>>,
  Holds<Without<Attempt, Fits<'spec' | 'digest', keyof contract.Attempt>>>,
  Holds<Without<Verification, Fits<'record_digest' | 'check_order', keyof contract.Verification>>>,
  Holds<Without<BehaviorRun, Fits<'binding' | 'image', keyof contract.BehaviorRun>>>,
  Holds<ContextLayer['path'] extends undefined ? true : false>,
];

test('外部リンクを解釈する依存のない契約以外は型だけで参照する', async () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const services = await readFile(
    new URL('../../../packages/contracts/src/services.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(services, /\b(?:import|require)\b|\bfrom\s+['"]/);
  let found = 0;
  for (const name of await readdir(root, { recursive: true })) {
    if (!/\.tsx?$/.test(name)) continue;
    const source = await readFile(path.join(root, name), 'utf8');
    const all = source.match(/['"`]@sacty\//g)?.length ?? 0;
    const typed = source.match(/^(?:import|export) type [^;'"`]*from ['"]@sacty\/[^'"]+['"];$/gm)?.length ?? 0;
    const parser = source.match(/^import \{[^}]*\} from '@sacty\/contracts\/services';$/gm)?.length ?? 0;
    assert.equal(typed + parser, all, name);
    found += all;
  }
  assert.ok(found > 0);
});

test('表にない値と、継承した名前は引かない', () => {
  const table = { ready: '確認待ち', empty: '' };
  assert.equal(lookup(table, 'ready'), '確認待ち');
  assert.equal(lookup(table, 'empty'), '');
  for (const key of ['archived', 'constructor', 'toString', '__proto__', '', undefined])
    assert.equal(lookup(table, key), undefined);
});
