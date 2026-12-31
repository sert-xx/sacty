import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseConfig } from '@sacty/config/load';
import { canPublish, managerAccess } from '../../../apps/manager/src/access.js';
import { parseArguments } from '../../../apps/manager/src/arguments.js';
import { root } from '../bundle.js';

const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
const guide = path.join('docs', 'guide.md');
const documents = [
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'START.md',
  'assets/review/README.md',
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

// 以前の名称が残ると、依頼の欄で選ぶ種類が見つからない。
test('資料が案内する開発の種類は、画面の名称と一致する', () => {
  const screen = globSync('apps/web/src/**/*.{ts,tsx}', { cwd: root }).map(read).join('\n');
  let checked = 0;
  for (const name of documents) {
    const text = read(name);
    assert.doesNotMatch(text, /「開発提案」/, name);
    for (const label of capture(text, /「(開発 · [^」\n]+)」/g)) {
      assert.ok(screen.includes(label), `${name}: ${label}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
});

// 登録だけで、差分の承認の前に GitHub へ書き込む。書き込む先と止め方を知らずに始められる入口を残さない。
test('PR を自動で作る先と、書き込みの止め方を、入口の資料が示す', () => {
  for (const name of ['README.md', 'README.en.md', 'SECURITY.md', guide]) {
    const text = read(name);
    for (const place of ['pr-を作る先と止め方', '書き込みを止める']) {
      assert.ok(text.includes(`settings.md#${place}`), `${name}: ${place}`);
    }
  }
});

// PR を作って終わりだと思うと、その後の AI の費用と、同じ PR の更新に気付けない。
test('PR を作った後も自動でレビューすることを、入口の資料が示す', () => {
  const place = 'guide.md#pr-を作った後の自動レビュー';
  for (const name of ['README.md', 'README.en.md', 'SECURITY.md', path.join('docs', 'settings.md')]) {
    assert.ok(read(name).includes(place), name);
  }
  for (const name of ['README.md', 'README.en.md', guide]) {
    assert.doesNotMatch(
      read(name),
      /自動では(?:確かめ|取り込[まみ])(?:ない|ません)|nothing checks it for you/,
      name,
    );
  }
});

const reviewSection = () => /^#### PR を作った後の自動レビュー\n([^]*?)^#### /m.exec(read(guide))?.[1] ?? '';

// 説明のない状態があると、途中や失敗を合格と読み違える。
test('自動レビューの資料は、記録の状態をすべて説明し、履歴の表示と一致する', () => {
  const section = reviewSection();
  const [phase = ''] = capture(read('packages/contracts/src/task/pull.ts'), /^ {2}phase: (.+);$/gm);
  const phases = capture(phase, /'([a-z]+)'/g);
  assert.ok(phases.length > 0);
  for (const name of phases) assert.ok(section.includes(`\`${name}\``), name);

  const task = read('packages/contracts/src/task/task.ts');
  for (const name of ['pr_feed', 'pr_review', 'pr_head', 'pr_watch_failed']) {
    assert.ok(section.includes(`\`task.${name}\``) && task.includes(`  ${name}?: `), name);
  }
  for (const [text, file] of [
    ['取得できていない部分がある', 'packages/application/src/pulls/watch.ts'],
    ['PR の自動確認を完了できませんでした', 'packages/application/src/pulls/watch.ts'],
    ['失敗していた PR の自動確認が、最後まで完了しました', 'packages/application/src/pulls/watch.ts'],
    ['PR のレビューを終えられませんでした', 'packages/application/src/transitions.ts'],
  ] as const) {
    assert.ok(section.includes(`「${text}」`) && read(file).includes(text), text);
  }
});

test('自動レビューの結果の名前は、資料、画面、CLI で一致する', () => {
  const rows = reviewSection().split('\n');
  const cli = read('apps/cli/src/show/pull-review.ts');
  const labels = read('apps/web/src/features/detail/labels.ts');
  const block = /^export const PULL_REVIEWS[^]*?^\};/m.exec(labels)?.[0] ?? '';
  const shown = [...block.matchAll(/^ {2}([a-z]+): \{ label: '([^']+)'/gm)];
  assert.ok(shown.length > 0);
  for (const [, phase = '', label = ''] of shown) {
    assert.ok(cli.includes(`${phase}: ['${label}'`), label);
    assert.ok(
      rows.some((row) => row.startsWith('|') && row.includes(label) && row.includes(`\`${phase}\``)),
      label,
    );
  }
});

// 上限を超えると自動では進まない。資料の数だけが古いと、人の確認が要ることに気付けない。
test('自動レビューの資料にある上限は、実装と一致する', () => {
  const limit = (file: string, name: string): number => {
    const [value = ''] = capture(read(file), new RegExp(`^(?:export )?const ${name} = ([0-9_]+);$`, 'gm'));
    assert.notEqual(value, '', name);
    return Number(value.replaceAll('_', ''));
  };
  const section = reviewSection();
  const rounds = limit('packages/application/src/pulls/cycle.ts', 'maxRounds');
  const posts = limit('packages/contracts/src/job.ts', 'maxPullComments');
  const length = limit('packages/contracts/src/job.ts', 'maxPullCommentLength');
  const problems = limit('packages/contracts/src/policy.ts', 'maxEarlier');
  for (const text of [
    `同じ版では ${rounds} 回まで`,
    `1 回に ${posts} 件、1 件 ${length.toLocaleString('en-US')} 文字`,
    `合計 ${problems} 件まで`,
  ]) {
    assert.ok(section.includes(text), text);
  }
  const corrections = read(path.join('docs', 'corrections.md'));
  for (const text of [`一度に確かめるのは${problems}件まで`, `依頼ごとに合計${problems}件です`]) {
    assert.ok(corrections.includes(text), text);
  }
});

test('観点資料の分担と数は、担当に渡すものと一致する', () => {
  const source = read('apps/runtime/src/prompt/viewpoints.ts');
  const notes = read('assets/review/README.md');
  const counts = [0, 0];
  for (const lens of ['acceptance', 'scope', 'maintenance']) {
    const assigned = capture(source, new RegExp(`^ {2}${lens}: \\[(.+)\\],$`, 'gm')).map((list) =>
      capture(list, /'([A-Z]-[0-9]+)'/g),
    );
    assert.equal(assigned.length, counts.length, lens);
    for (const [i, ids] of assigned.entries()) counts[i] += ids.length;
    const cells = assigned.map((ids) => ids.join('、')).join(' | ');
    assert.ok(notes.includes(`| \`${lens}\` | ${cells} |`), lens);
  }
  const [code, written] = counts;
  assert.ok(notes.includes(`コードなら ${code} 観点、文書なら ${written} 観点`));
  assert.ok(reviewSection().includes(`コードを含む変更は ${code} 観点、文書だけの変更は ${written} 観点`));
});

// 注釈を外すだけで、差分を承認する前に GitHub へ書き込む。
test('設定例は、github を無効にしたまま、有効にしたときの書き込みと止め方の場所を示す', () => {
  const example = read('examples/sacty-v2.yaml');
  assert.doesNotMatch(example, /^ +github: /m);
  const [note = ''] = capture(example, /((?:^ +# .*\n)+) +# github: /gm);
  for (const text of ['差分の承認前', 'ドラフト PR', 'docs/settings.md の「PR を作る先と止め方」']) {
    assert.ok(note.includes(text), text);
  }
});

// 写すと起動しなくなる。依頼に残る同じ名前の記録は、許可の設定ではない。
test('廃止した pr_first を設定する例は、どの資料にもなく、移行の手順だけがある', () => {
  for (const name of documents) assert.doesNotMatch(read(name), /^[ \t#]*pr_first[ \t]*:/m, name);
  const settings = read(path.join('docs', 'settings.md'));
  const migration = /^#### `pr_first` を使っていた場合\n([^]*?)^#{1,4} /m.exec(settings)?.[1] ?? '';
  const points = ['廃止しました', '起動しません', '項目ごと消します', '受付済みの依頼の方式は変わりません'];
  for (const text of points) assert.ok(migration.includes(text), text);
  for (const name of ['README.md', 'README.en.md']) {
    assert.ok(read(name).includes('docs/settings.md#pr_first-を使っていた場合'), name);
  }
});

test('PR 方式の資料が案内する CLI の表示がある', () => {
  const manual = read(guide);
  const settings = read(path.join('docs', 'settings.md'));
  const cli = globSync('apps/cli/src/**/*.ts', { cwd: root }).map(read).join('\n');
  for (const label of ['PR 方式の公開先', 'PR 方式の作業対象']) {
    assert.ok(settings.includes(`「${label}」`) && cli.includes(`'${label}'`), label);
  }
  assert.ok(manual.includes('「納品方式」') && cli.includes("'納品方式'"));
  for (const status of ['マージ待ち', 'マージ済み', 'マージされずに終了', '発行した版と不一致']) {
    assert.ok(manual.includes(`| ${status} |`) && cli.includes(`'${status}'`), status);
  }
});

// 止めた版は GitHub でマージできてしまう。資料から探せない警告では、続け方もやめ方も分からない。
test('PR ができた後に止めた版の資料は、画面と CLI の表示から引ける', () => {
  const section = /^#### PR ができた後に止めたとき\n([^]*?)^#{1,4} /m.exec(read(guide))?.[1] ?? '';
  for (const [text, file] of [
    ['この PR はマージしないでください', 'apps/web/src/features/detail/pull-notice.ts'],
    ['引き継ぎ停止中', 'apps/web/src/features/detail/model.ts'],
  ] as const) {
    assert.ok(section.includes(`「${text}」`) && read(file).includes(`'${text}'`), text);
  }
  const cli = read('apps/cli/src/show/pull.ts');
  for (const text of ['この依頼を続ける', 'この版をやめる'])
    assert.ok(section.includes(`| ${text} |`) && cli.includes(`'${text}'`), text);
});

// 説明が実装と違うと、公開できない設定を勧めるか、絞ったはずの公開先が広がることに気付けない。
test('Manager から PR を作る例は、登録の対象を公開先にし、運用設定の制限を優先する', () => {
  const manual = read('docs/git-project.md');
  const section = /^### Manager から PR を作る\n([^]*?)^#{1,3} /m.exec(manual)?.[1] ?? '';
  const [command = ''] = capture(section, /^```sh\n([^]*?)^```$/gm);
  assert.match(command, /^SACTY_CONFIG=\S+ \\\n/);
  const [args = ''] = capture(command, /^ +bin\/sacty-manager (.+)$/gm);
  const { as, backend, publish } = parseArguments(args.split(' '));
  assert.equal(publish, true);

  const example = read('examples/oidc/sacty-v2.yaml');
  const settings = parseConfig(example, '/etc');
  assert.ok(backend in (settings.backends ?? {}), backend);
  assert.equal(managerAccess(settings, as).definable?.('example/warehouse'), true);

  const [projects = ''] = capture(section, /^```yaml\n(projects:\n[^]*?)^```$/gm);
  assert.notEqual(projects, '');
  const limited = managerAccess(parseConfig(`${example}\n${projects}`, '/etc'), as);
  assert.equal(limited.definable?.('example/warehouse'), false);
  assert.equal(canPublish(limited, 'example/warehouse', 'main'), true);
  assert.equal(canPublish(limited, 'example/warehouse', 'release'), false);

  const service = read('apps/manager/src/service.ts');
  const [limit = ''] = capture(service, /^const definitionTimeoutMs = ([0-9_]+);$/gm);
  assert.ok(section.includes(`\n${Number(limit.replaceAll('_', '')) / 1000} 秒以内`), limit);
});

test('Manager の公開先に触れる資料は同じ説明を指し、設定例は公開を有効にしない', () => {
  const guides = ['cloud', 'guide', 'manager', 'oidc-docker', 'settings'].map((name) => `docs/${name}.md`);
  for (const name of ['SECURITY.md', ...guides]) {
    assert.ok(read(name).includes('git-project.md#manager-から-pr-を作る'), name);
  }
  // 登録を読まない、公開先を別に書く、という以前の説明を残さない。
  for (const name of documents) {
    assert.doesNotMatch(read(name), /登録ファイルを読みません|`-publish` と公開先の登録/, name);
  }
  const examples = globSync('examples/**/*.{yaml,mjs}', { cwd: root });
  assert.ok(examples.length > 0);
  for (const name of examples) assert.doesNotMatch(read(name), /-publish\b/, name);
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
