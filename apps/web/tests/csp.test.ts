import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { externalize, externalizeDirectory } from '../scripts/csp';
import { all, attribute, textOf } from './dom';

const sources = (html: string) => all(html, 'script').map((node) => attribute(node, 'src')?.slice(1) ?? '');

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
  const scripts = all(page.html, 'script');
  assert.deepEqual(scripts.map(textOf), ['', '', '']);
  assert.equal(attribute(scripts[2], 'id'), 'boot');
  assert.equal(attribute(scripts[1], 'async'), '');
});

test('引用符内の記号、タグの大小文字、コメント、データをブラウザの規則で区別する', () => {
  const before = `<!-- <script>comment()</script> --><script type='application/json'>{"a":1}</script>`;
  const after = '<script src = "/bundle.js"></script>';
  const script = '<SCRIPT data-key="a > b">boot()\r\n</SCRIPT >';
  const page = externalize(before + script + after);
  assert.deepEqual([...page.files.values()], ['boot()\r\n']);
  assert.ok(page.html.startsWith(before) && page.html.endsWith(after));
  const nodes = all(page.html, 'script');
  assert.equal(nodes.length, 3);
  assert.equal(attribute(nodes[1], 'data-key'), 'a > b');
  assert.equal(page.files.get(sources(page.html)[1]), 'boot()\r\n');
  assert.deepEqual(externalize(page.html), { html: page.html, files: new Map() });
});

test('終わりが不明な起動スクリプトは書き出さない', () => {
  assert.throws(() => externalize('<script>unfinished()'), /範囲/);
});

test('実行しないデータは残し、二度目の処理では何も変えない', () => {
  const data = '<script type="application/json">{"a":1}</script>';
  assert.deepEqual(externalize(data), { html: data, files: new Map() });
  const once = externalize('<script>run()</script>').html;
  assert.deepEqual(externalize(once), { html: once, files: new Map() });
});

test('最初の画面がなければビルドを完了しない', async (t) => {
  await assert.rejects(externalizeDirectory(await temporary(t)), /index\.html/);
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
  await writeFile(path.join(root, 'index.html'), '<p STYLE = "color:red">表示</p>');
  await assert.rejects(externalizeDirectory(root), /インラインのスタイル/);
  await writeFile(path.join(root, 'index.html'), '<!-- <style>comment</style> --><p>表示</p>');
  await externalizeDirectory(root);
});
