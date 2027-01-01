import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../../node/bundle.js';
import { isReadyFile } from '../contents.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const releasing = read('RELEASING.md');

/** 正規表現の最初の括弧に一致した文字列を、出てくる順に返す。 */
const capture = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, value]) => value);

/** 公開の手順が案内するコマンド。行末の \ で続く行は、1 行にまとめる。 */
const commands = capture(releasing, /^```sh\n(.*?)^```/gms)
  .join('')
  .replaceAll('\\\n', '');

// 省略すると、正式版が Latest になり、v1 の利用者に更新として知らされる。
test('v2 を公開するコマンドは、Latest にしないことを毎回明示する', () => {
  const releases = commands.split('\n').filter((line) => /\bgh release (create|edit)\b/.test(line));
  assert.ok(releases.length > 0);
  for (const line of releases) assert.match(line, /\s--latest=false(\s|$)/, line);
});

test('公開の手順は、候補の履歴を上書きせず、main と既存のタグを書き換えない', () => {
  const pushes = capture(commands, /^git push (.+)$/gm);
  assert.deepEqual(pushes, ['origin "$COMMIT:refs/heads/v2-candidate"', 'origin "refs/tags/v$VERSION"']);
});

test('取り下げでは版と下書きを先に確認し、タグも取得済みの版も差し替えない', () => {
  const withdrawal = releasing.split('## 候補を取り下げるとき')[1]?.split('## 間違えたとき')[0];
  assert.ok(withdrawal);
  assert.match(withdrawal, /--json tagName,isDraft,url/);
  assert.match(withdrawal, /下書きだけを削除.*タグは残します/);
  assert.match(withdrawal, /公開済み.*切り戻し/);
  assert.doesNotMatch(withdrawal, /--cleanup-tag|--clobber|git tag -[df]/);
});

test('候補のブランチへの push で、時間のかかる試験が始まる', () => {
  const workflow = read('.github/workflows/check.yml');
  const [branch] = capture(commands, /:refs\/heads\/([\w-]+)"/g);
  assert.ok(branch);
  assert.match(workflow, new RegExp(`^ {2}push:\\n {4}branches: \\[v2, ${branch}\\]$`, 'm'));
  assert.match(workflow, new RegExp(`^ {4}if: .* \\|\\| github\\.ref == 'refs/heads/${branch}'$`, 'm'));
});

test('公開の手順が使う make の対象とスクリプトがある', () => {
  const makefile = read('Makefile');
  const targets = capture(commands, /^make ([a-z -]+)/gm).flatMap((words) => words.trim().split(' '));
  const scripts = capture(commands, /(scripts\/\S+\.(?:ts|sh))/g);
  assert.ok(targets.length > 0 && scripts.length > 0);
  for (const target of targets) assert.ok(makefile.includes(`\n${target}:`), `make ${target}`);
  for (const script of scripts) assert.ok(existsSync(path.join(root, script)), script);
});

test('公開の手順が挙げるファイルに、今の版が書いてある', () => {
  const { version } = JSON.parse(read('package.json')) as { version: string };
  const [line = ''] = capture(releasing, /^1\. (版を .*)$/gm);
  const files = capture(line, /`([^`]+)`/g);
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(read(file).includes(version), file);
});

test('保守者と貢献者の資料は、ソースにだけ入れ、リンク先がある', () => {
  for (const name of ['RELEASING.md', 'CONTRIBUTING.md']) {
    assert.ok(!isReadyFile(name), name);
    for (const link of capture(read(name), /\]\(([^)\s#]+)[^)\s]*\)/g)) {
      if (!/^[a-z]+:/.test(link)) assert.ok(existsSync(path.join(root, link)), `${name}: ${link}`);
    }
  }
});
