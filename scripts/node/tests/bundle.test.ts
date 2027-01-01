import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { readReferences } from '../../../apps/runtime/src/prompt/viewpoints.js';
import { bundle, root } from '../bundle.js';

async function temporary(t: TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-bundle-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('CommonJS の依存を含めて、拡張子のない 1 ファイルとして動く', async (t) => {
  const source = await temporary(t);
  const legacy = path.join(source, 'node_modules/legacy');
  await mkdir(legacy, { recursive: true });
  await writeFile(path.join(legacy, 'package.json'), '{"name":"legacy","main":"index.js"}');
  await writeFile(path.join(legacy, 'index.js'), "exports.join = require('path').posix.join;");
  const entry = path.join(source, 'main.ts');
  await writeFile(
    entry,
    [
      '#!/usr/bin/env node',
      "import { createRequire } from 'node:module';",
      "import legacy from 'legacy';",
      "const value: string = legacy.join('a', 'b');",
      'console.log(value, typeof createRequire);',
    ].join('\n'),
  );

  const target = path.join(await temporary(t), 'program');
  await writeFile(target, await bundle(entry));

  assert.equal(execFileSync(process.execPath, [target], { encoding: 'utf8' }), 'a/b function\n');
});

test('依存の著作権表示を配布物に残す', async (t) => {
  const source = await temporary(t);
  const licensed = path.join(source, 'node_modules/licensed');
  await mkdir(licensed, { recursive: true });
  await writeFile(path.join(licensed, 'package.json'), '{"name":"licensed","type":"module","main":"index.js"}');
  await writeFile(
    path.join(licensed, 'index.js'),
    '/*!\n * Copyright (c) Example Authors\n */\nexport const value = 1;',
  );
  const entry = path.join(source, 'main.ts');
  await writeFile(entry, "import { value } from 'licensed';\nconsole.log(value);");

  assert.match(await bundle(entry), /Copyright \(c\) Example Authors/);
});

test('観点の資料を含めて、リポジトリの外で 1 ファイルだけで動く', async (t) => {
  const directory = await temporary(t);
  const entry = path.join(directory, 'main.ts');
  await writeFile(
    entry,
    [
      `import { viewpoints } from ${JSON.stringify(path.join(root, 'apps/runtime/src/prompt/viewpoints.ts'))};`,
      "const pull_review = { head: 'c'.repeat(40), ci: 'none', comments: [] };",
      "const patches = ['', 'diff --git a/a.md b/a.md'];",
      "const lenses = ['acceptance', 'scope', 'maintenance'];",
      'const inputs = patches.flatMap((patch) => lenses.map((lens) => ({ lens, patch, pull_review })));',
      "console.log(inputs.map((input) => viewpoints({ input })).join(''));",
    ].join('\n'),
  );
  const target = path.join(directory, 'program');
  await writeFile(target, await bundle(entry));

  const shown = execFileSync(process.execPath, [target], { encoding: 'utf8' });
  const originals = Object.entries(readReferences());
  assert.equal(originals.length, 12);
  for (const [id, text] of originals) assert.ok(shown.includes(text), id);
});

test('観点の資料を使わないプログラムには、それを含めない', async (t) => {
  const entry = path.join(await temporary(t), 'main.ts');
  await writeFile(entry, "console.log('ok');");

  assert.ok((await bundle(entry)).length < 1000);
});

test('見つからない依存を残したまま配布物を作らない', async (t) => {
  const entry = path.join(await temporary(t), 'main.ts');
  await writeFile(entry, "try { require('absent-driver'); } catch { console.log('absent'); }");

  await assert.rejects(bundle(entry), /absent-driver/);
});
