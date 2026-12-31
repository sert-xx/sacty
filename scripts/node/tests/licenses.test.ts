import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { bundleProgram } from '../bundle.js';
import { fromComment, packageNotices, parseNotices } from '../licenses.js';

const terms = 'Copyright (c) Example Authors\n\nPermission is hereby granted, free of charge, to any person';

async function place(t: TestContext, files: Readonly<Record<string, string>>): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'sacty-licenses-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), text);
  }
  return directory;
}

test('プログラムに、製品と実際に束ねた依存だけの利用条件を付ける', async (t) => {
  const hostile = `${terms}\r\n*/ process.exit(9); /*\u2028process.exit(8);`;
  const directory = await place(t, {
    'main.ts': "import { value } from 'used';\nconsole.log(value);",
    'node_modules/used/package.json': '{"name":"used","version":"1.2.3","type":"module","main":"index.js"}',
    'node_modules/used/index.js': "import 'idle';\nexport const value = 'ok';",
    'node_modules/used/LICENSE': hostile,
    'node_modules/used/NOTICE.txt': 'Example attribution',
    'node_modules/idle/package.json': '{"name":"idle","version":"1.0.0","main":"index.js","sideEffects":false}',
    'node_modules/idle/index.js': 'export const idle = 1;',
  });
  const program = path.join(directory, 'program.mjs');
  const code = await bundleProgram(path.join(directory, 'main.ts'));
  await writeFile(program, code);

  assert.equal(execFileSync(process.execPath, [program], { encoding: 'utf8' }), 'ok\n');
  const notices = parseNotices(fromComment(code));
  assert.deepEqual(
    notices.map(({ title }) => title),
    ['Sacty v2 (LICENSE)', 'Sacty v2 (LICENSE.Kouba)', 'used 1.2.3'],
  );
  const text = notices.at(-1)?.text ?? '';
  assert.ok(text.includes(terms));
  assert.match(text, /\[NOTICE\.txt\]\n\nExample attribution/);
});

test('利用条件の全文がない依存は、名前と原文の保存先を示して止める', async (t) => {
  const directory = await place(t, {
    'node_modules/@example/bare/package.json': '{"name":"@example/bare","version":"1.0.0","license":"MIT"}',
    'node_modules/@example/bare/README.md': '# bare\n\n## License\n\nMIT',
    'node_modules/readme/package.json': '{"name":"readme","version":"2.0.0"}',
    'node_modules/readme/README.md': `# readme\n\n## License\n\n${terms}`,
  });
  const files = ['@example/bare/index.js', 'readme/lib/index.js'].map((name) =>
    path.join(directory, 'node_modules', name),
  );
  const supplements = path.join(directory, 'licenses');
  await assert.rejects(packageNotices(files, supplements), (error: Error) => {
    assert.match(error.message, /@example\/bare 1\.0\.0 → licenses\/@example-bare-1\.0\.0\.txt/);
    assert.doesNotMatch(error.message, /readme 2\.0\.0/);
    return true;
  });

  await mkdir(supplements);
  await writeFile(path.join(supplements, '@example-bare-1.0.0.txt'), terms);
  const notices = await packageNotices(files, supplements);
  assert.deepEqual(notices[0], { title: '@example/bare 1.0.0', text: terms });
  assert.ok(notices[1].text.startsWith('[README.md]\n\n# readme'));
});

test('依存の内側に同梱された別のパッケージの利用条件も集める', async (t) => {
  const directory = await place(t, {
    'node_modules/outer/package.json': '{"name":"outer","version":"3.0.0"}',
    'node_modules/outer/license.md': 'outer terms',
    'node_modules/outer/dist/package.json': '{"type":"module"}',
    'node_modules/outer/dist/compiled/inner/package.json': '{"name":"inner"}',
    'node_modules/outer/dist/compiled/inner/LICENSE': 'inner terms',
  });
  const file = path.join(directory, 'node_modules/outer/dist/compiled/inner/cjs/index.js');
  assert.deepEqual(await packageNotices([file], directory), [
    { title: 'inner in outer 3.0.0', text: '[LICENSE]\n\ninner terms' },
    { title: 'outer 3.0.0', text: '[license.md]\n\nouter terms' },
  ]);
});
