import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseGitUrl } from '@sacty/config/git-url';
import { parseConfig } from '@sacty/config/load';
import { permitTarget } from '@sacty/config/permit';
import { root } from '../bundle.js';
import { boldNames, capture, linksOf } from './documents.js';
import { missing, uncited } from './screen.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const japanese = read('README.md');
const english = read('README.en.md');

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

/** 画面の名称ではなく、強調のために太字にした語句。 */
const emphasis = [
  'Git パッチまたはドラフト PR',
  'AI の契約に応じてかかる',
  'Git patch or draft pull request',
  'Depends on your AI contract',
];

/** 太字で引用した画面の名称。文、上の語句、段落や項目の書き出しの見出しは含まない。 */
const labels = (text: string) =>
  boldNames(text.replace(/^(?:- )?\*\*[^*\n]+\*\*[\u3000,]/gm, '')).filter((bold) => !emphasis.includes(bold));

// 画面だけを直すと、入口の手順で押すものが見つからない。
test('入口が引用する画面の名称は、その言語の画面にあり、日本語と英語で同じものを指す', () => {
  assert.ok(labels(japanese).length > 0 && labels(english).length > 0);
  assert.deepEqual(missing(labels(japanese), 'ja'), []);
  assert.deepEqual(missing(labels(english), 'en'), []);
  assert.deepEqual(uncited(labels(english), japanese), []);
});

// デモの AI は、決まった日本語だけを読み分ける。英語の入口でも、訳さずに写してもらう。
test('英語の入口がデモで使う日本語の入力は、画面の試験、日本語の入口と同じ', () => {
  const demo = read('.tools/web/smoke/correction.mjs');
  const inputs = capture(english, /`([^`\n]*\p{Script=Han}[^`\n]*)`/gu);
  assert.ok(inputs.length > 0);
  for (const input of inputs) assert.ok(demo.includes(input) && japanese.includes(input), input);
});

test('入口は、同じ言語の利用者ガイドと製品仕様を案内する', () => {
  for (const kind of ['user', 'spec']) {
    assert.ok(linksOf(japanese).includes(`docs/${kind}/README.md`), kind);
    assert.ok(linksOf(english).includes(`docs/${kind}/README.en.md`), kind);
  }
});
