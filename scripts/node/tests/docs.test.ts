import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../bundle.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const guide = path.join('docs', 'guide.md');
const documents = [
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'START.md',
  ...globSync(['docs/*.md', 'docker/images/*.md'], { cwd: root }),
];

/** 正規表現の最初の括弧に一致した文字列を、出てくる順に返す。 */
const capture = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, value]) => value);

/** GitHub が見出しに付ける、ページ内リンクの名前。 */
const anchors = (name: string) =>
  capture(read(name), /^#{1,6} (.+)$/gm).map((heading) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
      .replaceAll(' ', '-'),
  );

test('公開する資料のリンク先に、ファイルと見出しがある', () => {
  assert.ok(documents.includes(guide));
  for (const name of documents) {
    for (const link of capture(read(name), /\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link)) continue;
      const [file, fragment] = link.split('#');
      const target = file ? path.join(path.dirname(name), file) : name;
      assert.ok(existsSync(path.join(root, target)), `${name}: ${link}`);
      if (fragment) assert.ok(anchors(target).includes(fragment), `${name}: ${link}`);
    }
  }
});

// 操作の案内では、文ではない太字が画面の名称を指す。ほかの資料では、移動の順序を示す太字だけを調べる。
test('資料が案内する名称が画面にある', () => {
  const screen = globSync('apps/web/src/**/*.{ts,tsx}', { cwd: root }).map(read).join('\n');
  let checked = 0;
  for (const name of documents) {
    for (const text of capture(read(name), /\*\*([^*\n]+)\*\*/g)) {
      if (!text.includes(' → ') && (name !== guide || text.endsWith('。'))) continue;
      for (const label of text.split(' → ')) assert.ok(screen.includes(label), `${name}: ${label}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test('Cloud Run の雛形は、設定、環境変数、Secret の名前がそろっている', () => {
  const service = read('examples/cloud/service.yaml');
  const settings = read('examples/cloud/sacty-v2.yaml');
  const manual = read('docs/cloud.md');

  const defined = capture(service, /- name: ([A-Z][A-Z0-9_]*)$/gm);
  const used = capture(service + settings, /'env:([A-Z0-9_]+)'/g);
  assert.ok(defined.length > 0);
  assert.deepEqual(defined.sort(), [...new Set(used)].sort());

  const secrets = capture(service, /(?:secretKeyRef: \{name|secretName): ([a-z-]+)/g);
  const contexts = capture(settings, /kube_context: (\S+)/g);
  assert.ok(secrets.length > 0 && contexts.length > 0);
  for (const name of [...secrets, ...contexts]) assert.ok(manual.includes(`\`${name}\``), name);

  const [installed] = capture(read('examples/cloud/Dockerfile'), /^COPY .* (\/\S+)$/gm);
  for (const text of [service, manual, read('examples/oidc/cloud-run.yaml')]) {
    const files = capture(text, /-config,? (\/[^\s,]+)/g);
    assert.ok(files.length > 0);
    for (const file of files) assert.equal(file, installed);
  }
});
