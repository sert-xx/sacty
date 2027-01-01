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

test('検査したタグの下書きを照合し、正式版を Latest として公開してから再度検査する', () => {
  const releases = commands.split('\n').filter((line) => /\bgh release (create|edit)\b/.test(line));
  assert.equal(releases.length, 2);
  const [draft, publish] = releases;
  assert.match(draft, /create "v\$VERSION".*--verify-tag .*--draft .*--latest=false\b/);
  assert.match(publish, /edit "v\$VERSION".*--draft=false .*--prerelease=false .*--latest=true\b/);
  const [before, after] = commands.split(publish);
  assert.match(before, /^check_download$/m);
  assert.match(after, /releases\/latest/);
  assert.match(after, /^check_download$/m);
});

test('公開の手順は、候補の履歴を上書きせず、main と既存のタグを書き換えない', () => {
  const pushes = capture(commands, /^git push (.+)$/gm);
  assert.deepEqual(pushes, ['origin "$COMMIT:refs/heads/v2-candidate"', 'origin "refs/tags/v$VERSION"']);
});

test('公開済みの版やタグを差し替える操作は含めない', () => {
  assert.doesNotMatch(commands, /--cleanup-tag|--clobber|git tag -[df]|--force/);
});

test('候補のブランチへの push で、時間のかかる試験が始まる', () => {
  const workflow = read('.github/workflows/check.yml');
  const [branch] = capture(commands, /:refs\/heads\/([\w-]+)"/g);
  assert.ok(branch);
  assert.match(workflow, new RegExp(`^ {2}push:\\n {4}branches: \\[main, ${branch}\\]$`, 'm'));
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

test('配布物の版とロックファイルのルートの版が一致する', () => {
  const { version } = JSON.parse(read('package.json')) as { version: string };
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[''].version, version);
});

test('保守者と貢献者の資料は、ソースにだけ入れ、リンク先がある', () => {
  for (const name of ['RELEASING.md', 'CONTRIBUTING.md']) {
    assert.ok(!isReadyFile(name), name);
    for (const link of capture(read(name), /\]\(([^)\s#]+)[^)\s]*\)/g)) {
      if (!/^[a-z]+:/.test(link)) assert.ok(existsSync(path.join(root, link)), `${name}: ${link}`);
    }
  }
});
