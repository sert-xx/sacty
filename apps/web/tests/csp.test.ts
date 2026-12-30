import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { externalize, externalizeDirectory } from '../scripts/csp';

const sources = (html: string) => [...html.matchAll(/src="\/([^"]+)"/g)].map((match) => match[1]);

async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'console-csp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('埋め込みのスクリプトを、位置と属性を保って外部ファイルへ移す', () => {
  const page = externalize(
    '<body><script>first("$&")</script><script src="/app.js" async=""></script><script id="boot">second()</script></body>',
  );
  const [first, app, second] = sources(page.html);
  assert.equal(page.files.get(first), 'first("$&")');
  assert.equal(app, 'app.js');
  assert.equal(page.files.get(second), 'second()');
  assert.match(page.html, /<script id="boot" src="[^"]+"><\/script><\/body>$/);
  assert.doesNotMatch(page.html, /<script[^>]*>[^<]/);
});

test('実行しないデータは残し、二度目の処理では何も変えない', () => {
  const data = '<script type="application/json">{"a":1}</script>';
  assert.deepEqual(externalize(data), { html: data, files: new Map() });
  const once = externalize('<script>run()</script>').html;
  assert.deepEqual(externalize(once), { html: once, files: new Map() });
});

test('書き出し先の HTML が参照するファイルを作る', async (t) => {
  const root = await temporary(t);
  await writeFile(path.join(root, 'index.html'), '<p>表示</p><script>run("依頼")</script>');
  await externalizeDirectory(root);
  const [source] = sources(await readFile(path.join(root, 'index.html'), 'utf8'));
  assert.equal(await readFile(path.join(root, source), 'utf8'), 'run("依頼")');
});

test('CSP で無効になるインラインのスタイルを、最初の画面に残さない', async (t) => {
  const root = await temporary(t);
  await writeFile(path.join(root, 'index.html'), '<p style="color:red">表示</p>');
  await assert.rejects(externalizeDirectory(root), /インラインのスタイル/);
});
