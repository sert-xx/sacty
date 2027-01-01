import assert from 'node:assert/strict';
import { test } from 'node:test';

import { digest } from '@sacty/contracts/digest';
import { describe } from '@sacty/domain/job/source';
import { createFile } from '@sacty/system/worktree/files';

import { composeSactyV1 } from '../../src/sacty-v1.js';
import type { LayerEntry } from '../../src/sacty-v1.js';
import { layer, material, skill, warned } from './support.js';

const audit = createFile(Buffer.from('#!/usr/bin/env node\n'), true);
const image = createFile(Uint8Array.of(0, 255, 254, 0));

const stock = {
  'skills/org/stock/SKILL.md': skill('在庫を調べる', '[表](references/table.csv) と ../report/SKILL.md'),
  'skills/org/stock/references/table.csv': 'K-117,42\n',
  'skills/org/stock/examples/SKILL.md': '例',
  'skills/org/stock/empty': '',
  'skills/report/SKILL.md': skill('報告する'),
};

function compose(others: Record<string, LayerEntry>, texts = stock) {
  return composeSactyV1([layer('team', texts, others)]);
}

test('one skill with further files packs all skills, each with its files as they were', () => {
  const composition = compose({
    'skills/org/stock/scripts/audit.mjs': audit,
    'skills/org/stock/logo.png': image,
    'skills/org/.git': 'unread',
  });
  const { pack = {}, record } = composition;
  assert.deepEqual(Object.keys(pack).sort(), [
    'skills/report/SKILL.md',
    'skills/stock/SKILL.md',
    'skills/stock/empty',
    'skills/stock/examples/SKILL.md',
    'skills/stock/logo.png',
    'skills/stock/references/table.csv',
    'skills/stock/scripts/audit.mjs',
    'skills/writing/SKILL.md',
  ]);
  assert.deepEqual(pack['skills/stock/scripts/audit.mjs'], audit);
  assert.deepEqual(pack['skills/stock/logo.png'], image);
  assert.deepEqual(record.scripts, ['skills/stock/scripts/audit.mjs']);
  assert.deepEqual(record.files?.['skills/stock/logo.png'], describe(image));

  const { pack: identity, skills } = material(composition);
  assert.equal(identity, digest(record.files));
  assert.deepEqual(skills.stock, {
    source: 'team/skills/org/stock/SKILL.md',
    text: '',
    locked: false,
    description: '在庫を調べる',
    packed: true,
  });
  assert.ok(Object.values(skills).every(({ packed, text }) => packed === true && text === ''));
  assert.deepEqual(record.warnings, []);
});

test('a byte, a path or the executable bit each change the pack and the stages', () => {
  const script = 'skills/org/stock/scripts/audit.mjs';
  const changes: Record<string, LayerEntry>[] = [
    { [script]: audit },
    { [script]: createFile(Buffer.from('#!/usr/bin/env node\n '), true) },
    { [script]: createFile(Buffer.from('#!/usr/bin/env node\n')) },
    { 'skills/org/stock/scripts/check.mjs': audit },
  ];
  const variants = changes.map((others) => compose(others));
  assert.equal(new Set(variants.map((composition) => material(composition).pack)).size, variants.length);
  assert.equal(new Set(variants.map(({ stages }) => digest(stages))).size, variants.length);
  assert.deepEqual(compose({ [script]: audit }), variants[0]);
});

test('a skill that another layer has replaced does not reach the pack', () => {
  const parent = layer('company', stock);
  const child = layer('team', { 'skills/stock/SKILL.md': skill('別の手順') });
  const composition = composeSactyV1([parent, child]);
  assert.equal(composition.pack, undefined);
  assert.equal(material(composition).skills.stock.source, 'team/skills/stock/SKILL.md');
});

test('a script without the executable bit is material to read', () => {
  const composition = compose({
    'skills/org/stock/scripts/audit.mjs': createFile(Buffer.from('export {};\n')),
    'skills/org/stock/run': createFile(Buffer.from('#!/bin/sh\n')),
    'skills/org/stock/examples/sample.py': createFile(Buffer.from('print(1)\n')),
  });
  assert.equal(composition.record.scripts, undefined);
  const [{ source, message }, ...others] = warned(composition, /実行属性/);
  assert.equal(source, 'team/skills/org/stock/SKILL.md');
  assert.match(message, /（scripts\/audit\.mjs、run）/);
  assert.deepEqual(others, []);
});

test('an executable file that only a shell could start is named and not counted', () => {
  const composition = compose({
    'skills/org/stock/scripts/audit.mjs': createFile(Buffer.from('export {};\n'), true),
    'skills/org/stock/run': createFile(Buffer.from('echo synthetic\n'), true),
    'skills/org/stock/scripts/count.mjs': audit,
    // Some disks mark every file.
    'skills/org/stock/notes.md': createFile(Buffer.from('説明\n'), true),
    'skills/org/stock/logo.png': createFile(Uint8Array.of(0, 255), true),
  });
  assert.deepEqual(composition.record.scripts, ['skills/stock/scripts/count.mjs']);
  // They still arrive as they were, so that they can be read.
  assert.equal(composition.pack?.['skills/stock/run'].executable, true);
  const [{ source, message }, ...others] = warned(composition, /起動/);
  assert.equal(source, 'team/skills/org/stock/SKILL.md');
  for (const part of ['#! で始まらない', 'scripts/audit.mjs', 'run']) assert.ok(message.includes(part), part);
  assert.doesNotMatch(message, /count\.mjs|notes|logo|synthetic/);
  assert.deepEqual(others, []);
});

test('files with the name of a credential are named and never needed', () => {
  const composition = compose({
    'skills/org/stock/.npmrc': 'unread',
    'skills/org/stock/.env.example': 'unread',
    'skills/org/stock/certs/server.pem': 'unread',
  });
  const [{ message }] = warned(composition, /渡しません/);
  for (const name of ['.npmrc', '.env.example', 'certs/server.pem']) assert.ok(message.includes(name), name);
  assert.ok(Object.keys(composition.pack ?? {}).every((path) => !/npmrc|env|pem/.test(path)));
});

test('names that are one file on some disks stop with both names', () => {
  const pairs = [
    ['notes/A.md', 'notes/a.md'],
    ['data', 'Data/x.md'],
    ['\u304c.md', '\u304b\u3099.md'],
  ];
  for (const [first, second] of pairs) {
    const others = Object.fromEntries([first, second].map((name) => [`skills/report/${name}`, audit]));
    assert.throws(() => compose(others), /大文字と小文字/, first);
  }
  const skills = { 'skills/Review/SKILL.md': skill('大'), 'skills/review/SKILL.md': skill('小') };
  assert.throws(() => composeSactyV1([layer('team', skills)]), /Review.*review|review.*Review/);
});

test('sizes that no worker accepts stop with the place', () => {
  const large = createFile(Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.throws(() => compose({ 'skills/report/data.bin': large }), /team\/skills\/report\/data\.bin: .*4 MiB/);

  const allowed = createFile(Buffer.alloc(4 * 1024 * 1024));
  const many = Object.fromEntries(
    Array.from({ length: 9 }, (_, index) => [`skills/report/data${index}.bin`, allowed]),
  );
  assert.throws(() => compose(many), /team\/skills\/report\/SKILL\.md: .*32 MiB/);
});

test('texts that would burden every request are packed instead', () => {
  const texts = (size: number) => ({ 'skills/a/SKILL.md': skill('大きい', 'x'.repeat(size)) });
  assert.equal(composeSactyV1([layer('team', texts(100 * 1024))]).pack, undefined);
  const composition = composeSactyV1([layer('team', texts(256 * 1024))]);
  assert.equal(material(composition).skills.a.packed, true);
  assert.ok(composition.pack?.['skills/a/SKILL.md']);

  // Its text could not be sent, but its bytes can.
  const binary = composeSactyV1([layer('team', {}, { 'skills/b/SKILL.md': image })]);
  assert.deepEqual(binary.pack?.['skills/b/SKILL.md'], image);
});
