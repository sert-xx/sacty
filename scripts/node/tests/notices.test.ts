import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { programs } from '../bundle.js';
import { parseNotices, renderNotices, toComment, type Notice } from '../licenses.js';
import { collectNotices, noticesFile, writeWebNotices, type Polyfill } from '../notices.js';

const out = 'apps/web/out';
const chunks = `${out}/_next/static/chunks`;

async function place(t: TestContext, files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'sacty-notices-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
  return root;
}

function installed(directory: string, name: string): Record<string, string> {
  return {
    [`node_modules/${directory}/package.json`]: JSON.stringify({ name, version: '1.0.0' }),
    [`node_modules/${directory}/LICENSE`]: `${name} terms`,
  };
}

/** 参照元の名前と原文から、Next.js が書き出す形のソースマップを作る。 */
function sourceMap(files: Readonly<Record<string, string>>): string {
  return JSON.stringify({ version: 3, sources: Object.keys(files), sourcesContent: Object.values(files) });
}

const project = 'turbopack:///[project]';
const polyfills = 'node_modules/next/dist/build/polyfills';
const legacy = 'legacy()';
const confirmed: Polyfill = {
  sha256: createHash('sha256').update(`${legacy}\n`).digest('hex'),
  licenses: [
    { title: 'bundled 1.0.0', file: 'licenses/bundled.txt' },
    { title: 'another 2.0.0', file: 'licenses/another-2.0.0.txt' },
  ],
};

const exported: Readonly<Record<string, string>> = {
  LICENSE: 'product terms',
  'LICENSE.Kouba': 'Kouba terms',
  'licenses/shadcn-ui.txt': 'component terms',
  'licenses/bundled.txt': 'bundled terms',
  'licenses/another-2.0.0.txt': 'another terms',
  'apps/web/package.json': '{}',
  ...installed('next', 'next'),
  [`${polyfills}/polyfill-nomodule.js`]: `${legacy}\n`,
  ...installed('next/dist/compiled/react-dom', 'react-dom'),
  ...installed('tailwindcss', 'tailwindcss'),
  ...installed('lucide-react', 'lucide-react'),
  ...installed('@example/ui', '@example/ui'),
  ...installed('unused', 'unused'),
  [`${out}/index.html`]:
    '<script src="/_next/static/chunks/app.js" async=""></script><script src="/_next/static/chunks/old.js" noModule=""></script>',
  [`${out}/_next/static/id/_buildManifest.js`]: 'manifest()',
  [`${out}/_next/static/inline/0123.js`]: 'start()',
  // 参照を持たず、導入済みの polyfill とは末尾の改行だけが違う。
  [`${chunks}/old.js`]: legacy,
  [`${chunks}/0-old.js.map`]: sourceMap({ [`${project}/${polyfills}/polyfill-nomodule.js`]: `${legacy}\n` }),
  [`${chunks}/app.css`]: 'a{color:red}\n/*# sourceMappingURL=1-style.css.map*/',
  [`${chunks}/1-style.css.map`]: sourceMap({ [`${project}/apps/web/src/app/globals.css`]: 'a {}' }),
  [`${chunks}/app.js`]: 'app()\n\n//# sourceMappingURL=2-app.js.map',
  [`${chunks}/2-app.js.map`]: sourceMap({
    'turbopack:///[turbopack]/browser/runtime/base/runtime-base.ts': 'runtime()',
    [`${project}/apps/web/src/app/page.tsx`]: 'page()',
    [`${project}/node_modules/@example/ui/button.mjs`]: 'button()',
    [`${project}/node_modules/shared/src/utils/toCamelCase.ts`]: 'camel()',
    [`${project}/node_modules/next/src/client/app-bootstrap.ts`]: 'bootstrap()',
    [`${project}/node_modules/next/dist/compiled/react-dom/cjs/react-dom.js`]: 'dom()',
  }),
};

test('画面に入った依存だけの利用条件を付け、ソースマップだけを除く', async (t) => {
  const root = await place(t, exported);
  await writeWebNotices(root, confirmed);

  const read = (name: string) => readFile(path.join(root, name), 'utf8');
  const notices = parseNotices(await read(`${out}/${noticesFile}`));
  assert.deepEqual(
    notices.map(({ title }) => title),
    [
      'Sacty (LICENSE)',
      'Sacty (LICENSE.Kouba)',
      'Sacty (licenses/shadcn-ui.txt)',
      'bundled 1.0.0',
      'another 2.0.0',
      '@example/ui 1.0.0',
      'lucide-react 1.0.0',
      'next 1.0.0',
      'react-dom 1.0.0',
      'tailwindcss 1.0.0',
    ],
  );
  assert.equal(notices[3].text, 'bundled terms');
  assert.equal(await read(`${chunks}/app.js`), 'app()\n');
  assert.equal(await read(`${chunks}/app.css`), 'a{color:red}\n');
  for (const name of [`${out}/index.html`, `${chunks}/old.js`]) {
    assert.equal(await read(name), exported[name], name);
  }
  for (const name of ['0-old.js.map', '1-style.css.map', '2-app.js.map']) {
    assert.equal(existsSync(path.join(root, chunks, name)), false, name);
  }
});

/** 失敗した後に、一覧がなく、書き出した画面も変わっていないことを確かめる。 */
async function assertUntouched(root: string): Promise<void> {
  assert.equal(existsSync(path.join(root, out, noticesFile)), false);
  for (const name of [`${chunks}/app.js`, `${chunks}/2-app.js.map`]) {
    assert.equal(await readFile(path.join(root, name), 'utf8'), exported[name], name);
  }
}

test('分割マップの各区画から依存を集め、区切りだけの区画を除く', async (t) => {
  const root = await place(t, {
    ...exported,
    [`${chunks}/2-app.js.map`]: JSON.stringify({
      sources: [],
      sections: [
        { map: { sources: [`${project}/node_modules/@example/ui/button.mjs`] } },
        { map: { sources: [], mappings: 'A' } },
        { map: { sources: [`${project}/node_modules/next/dist/compiled/react-dom/cjs/react-dom.js`] } },
      ],
    }),
  });
  await writeWebNotices(root, confirmed);
  const notices = await readFile(path.join(root, out, noticesFile), 'utf8');
  assert.match(notices, /@example\/ui terms/);
  assert.match(notices, /react-dom terms/);
});

test('由来を確かめられないファイルがあれば、何も変えずに失敗する', async (t) => {
  const extra = `${chunks}/extra.js`;
  const cases: [string, RegExp, Record<string, string>][] = [
    ['参照も原文もない', /extra\.js/, { [extra]: 'extra()' }],
    ['スクリプトではない', /font\.woff2/, { [`${out}/_next/static/media/font.woff2`]: 'font' }],
    ['マップがない', /extra\.js/, { [extra]: 'extra()\n//# sourceMappingURL=gone.js.map' }],
    [
      '別のディレクトリのマップを指す',
      /static\/extra\.js/,
      { [`${out}/_next/static/extra.js`]: 'extra()\n//# sourceMappingURL=chunks/2-app.js.map' },
    ],
    [
      '画面の外のマップを指す',
      /extra\.js/,
      {
        [extra]: 'extra()\n//# sourceMappingURL=../../../../../../outside.js.map',
        'outside.js.map': sourceMap({ [`${project}/apps/web/src/app/page.tsx`]: 'extra()' }),
      },
    ],
    [
      '外部マップ',
      /extra\.js\.map/,
      {
        [`${extra}.map`]: JSON.stringify({
          sources: [`${project}/apps/web/src/app/page.tsx`],
          sections: [{ url: 'other.map' }],
        }),
      },
    ],
    [
      '区画の参照元が不明',
      /webpack:/,
      { [`${extra}.map`]: JSON.stringify({ sections: [{ map: { sources: ['webpack://extra/index.ts'] } }] }) },
    ],
    ['参照元が空', /extra\.js\.map/, { [`${extra}.map`]: '{}' }],
    ['知らない参照元', /webpack:/, { [`${extra}.map`]: sourceMap({ 'webpack://extra/index.ts': '' }) }],
    [
      'リポジトリの外の参照元',
      /outside\/index\.ts/,
      { [`${extra}.map`]: sourceMap({ [`${project}/node_modules/../../outside/index.ts`]: '' }) },
    ],
    [
      '更新で polyfill に依存が増えた',
      /polyfill が、依存を確かめた時と違います.*confirmedPolyfill/,
      {
        [`${polyfills}/polyfill-nomodule.js`]: `${legacy};added()\n`,
        [`${chunks}/old.js`]: `${legacy};added()`,
      },
    ],
    ['導入済みと違う polyfill が書き出された', /old\.js/, { [`${chunks}/old.js`]: `${legacy};added()` }],
    [
      '確かめていない別の polyfill が、マップにある原文のまま書き出された',
      /extra\.js/,
      {
        [extra]: 'extra()',
        [`${extra}.map`]: sourceMap({ [`${project}/${polyfills}/extra.js`]: 'extra()' }),
      },
    ],
  ];
  for (const [label, expected, files] of cases) {
    const root = await place(t, { ...exported, ...files });
    await assert.rejects(writeWebNotices(root, confirmed), expected, label);
    await assertUntouched(root);
  }
});

test('画面にあるリンクは、先を読まずに失敗する', async (t) => {
  const root = await place(t, { ...exported, 'outside.js.map': 'not a map' });
  await symlink(path.join(root, 'outside.js.map'), path.join(root, chunks, 'linked.js.map'));
  await assert.rejects(writeWebNotices(root, confirmed), /通常のファイルではない.*linked\.js\.map/);
  await assertUntouched(root);
});

test('polyfill に入った依存の原文がなければ、保存先を示して失敗する', async (t) => {
  const root = await place(t, exported);
  await rm(path.join(root, 'licenses/bundled.txt'));
  await assert.rejects(writeWebNotices(root, confirmed), /licenses\/bundled\.txt がない/);
  await assertUntouched(root);
});

test('配布物の一覧は、どれかの表示が欠けるか食い違えば作らない', async (t) => {
  const product: Notice = { title: 'Sacty (LICENSE)', text: 'product terms' };
  const driver: Notice = { title: 'driver 1.0.0', text: 'driver terms' };
  const files: Record<string, string> = { [`${out}/${noticesFile}`]: renderNotices([product]) };
  for (const name of Object.values(programs)) {
    files[`bin/${name}`] = `run();\n${toComment(renderNotices([product, driver]))}`;
  }
  const collected = await collectNotices(await place(t, files));
  assert.deepEqual(parseNotices(collected), [product, driver]);
  // 表示は製品名だけにする。区切りは、作成済みのプログラムからも読み取れるように変えない。
  assert.ok(collected.startsWith('Licenses and third-party notices for Sacty\n'));
  assert.match(collected, /^#### sacty-v2 notice: Sacty \(LICENSE\)$/m);

  const stale = { ...files, 'bin/sacty-runtime': 'run();\n' };
  await assert.rejects(collectNotices(await place(t, stale)), /bin\/sacty-runtime/);
  const mixed = { ...files, [`${out}/${noticesFile}`]: renderNotices([{ ...product, text: 'other' }]) };
  await assert.rejects(collectNotices(await place(t, mixed)), /一致しません/);
});
