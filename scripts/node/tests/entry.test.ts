import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseGitUrl } from '@sacty/config/git-url';
import { parseConfig } from '@sacty/config/load';
import { permitTarget } from '@sacty/config/permit';
import { root } from '../bundle.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const japanese = read('README.md');
const english = read('README.en.md');

/** 正規表現の最初の括弧に一致した文字列を、出てくる順に返す。 */
const capture = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, value]) => value);

/** 空行と注釈を除く。言語で違ってよいのは、注釈だけ。 */
const plain = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/(^|\s+)#\s.*$/, ''))
    .filter((line) => line.trim())
    .join('\n');

const commands = (text: string) => capture(text, /^```sh\n(.*?)^```/gms).map(plain);
const settings = (text: string) => capture(text, /^```yaml\n(.*?)^```/gms).map(plain);

test('日本語と英語の入口は、同じコマンドを同じ順に案内する', () => {
  assert.ok(commands(japanese).length > 0);
  assert.deepEqual(commands(english), commands(japanese));
});

test('入口が案内する make の対象、スクリプト、版がある', () => {
  const text = commands(japanese).join('\n');
  const targets = capture(text, /^make ([a-z-]+)/gm);
  const scripts = capture(text, /(scripts\/\S+\.sh)/g);
  assert.ok(targets.length > 0 && scripts.length > 0);
  for (const target of targets) assert.match(read('Makefile'), new RegExp(`^${target}:`, 'm'));
  for (const script of scripts) assert.ok(existsSync(path.join(root, script)), script);

  const { version } = JSON.parse(read('package.json')) as { version: string };
  const packages = capture(text, /sacty-v2-(\d\S*?)(?:\.tar\.gz)?$/gm);
  assert.deepEqual([...new Set(packages)], [version]);
});

test('入口の設定は、試験で読み込んでいる記入例に一致する', () => {
  const files = ['config.yaml', 'project-context/sacty.project.yaml', 'project-context/repositories.yaml'];
  const examples = [...files, 'sacty-v2.yaml'].map((name) => plain(read(`examples/git-project/${name}`)));
  assert.deepEqual(settings(japanese), examples);
  // 英語では、表示名だけを訳す。
  const unnamed = (texts: string[]) => texts.map((text) => text.replace(/^name: .+$/m, 'name:'));
  assert.deepEqual(unnamed(settings(english)), unnamed(examples));
});

// 入口は、記入例の対象では登録だけでドラフト PR になると案内する。写した人が、別の許可を探さずに済む。
test('記入例の作業対象は GitHub にあり、登録と使ってよい Git のほかに PR の許可を書かない', () => {
  const standard = read('examples/git-project/sacty-v2.yaml');
  const { git_access: access } = parseConfig(standard, root);
  const [registered = ''] = capture(read('examples/git-project/config.yaml'), /^ +\w+: (https:\S+)$/gm);
  const repositories = read('examples/git-project/project-context/repositories.yaml');
  const targets = capture(repositories, /^ +repository: (\S+)$/gm);
  assert.ok(registered !== '' && targets.length > 0);
  for (const repository of targets) {
    assert.ok(parseGitUrl(repository).github, repository);
    assert.deepEqual(permitTarget({ repository }, { access, registered, shared: true }), {}, repository);
  }

  // 以前の許可の一覧は、空でも残したまま動かさない。消すように知らせる。
  const retired = /pr_first は廃止しました.*削除/;
  for (const list of ['[]', '[example/warehouse]']) {
    assert.throws(() => parseConfig(`${standard}\npr_first: ${list}\n`, root), retired, list);
  }
});

// 英語の入口では、日本語の太字が画面の名称、日本語のコードが画面の試験でも使う入力を指す。
test('英語の入口が引用する日本語は、画面、デモの試験、日本語の入口と同じ', () => {
  const screen = globSync('apps/web/src/**/*.{ts,tsx}', { cwd: root }).map(read).join('\n');
  const demo = read('.tools/web/smoke/correction.mjs');
  const labels = capture(english, /\*\*([^*\n]*\p{Script=Han}[^*\n]*)\*\*/gu);
  const inputs = capture(english, /`([^`\n]*\p{Script=Han}[^`\n]*)`/gu);
  assert.ok(labels.length > 0 && inputs.length > 0);
  for (const label of labels) assert.ok(screen.includes(label) && japanese.includes(label), label);
  for (const input of inputs) assert.ok(demo.includes(input) && japanese.includes(input), input);
});
