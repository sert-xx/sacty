import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DefinitionTexts, ProjectSettings } from '@sacty/contracts/project-edit';

import { draftRestoration, draftSheet, readSheet } from '../src/project-sheet.js';

const base = 'a'.repeat(64);
const project = 'version: 1\nname: 在庫\n# 担当は編集者\ncontext:\n  format: sacty-v1\n  path: .\n';
const repositories = 'repositories:\n  web:\n    checks: [[node, --test]]\n';

function settings(files: DefinitionTexts, more: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    url: 'https://github.com/example/stock-context.git',
    commit: 'b'.repeat(40),
    digest: base,
    branch: 'main',
    files,
    history: [],
    proposals: [],
    ...more,
  };
}

/** What a person does in an editor. */
function edited(sheet: string, ...changes: [from: string, to: string][]): string {
  let text = sheet.replace('reason: ""', 'reason: 表示名を直す');
  for (const [from, to] of changes) {
    assert.ok(text.includes(from), `missing: ${from}\n${text}`);
    text = text.replace(from, to);
  }
  return text;
}

function refuses(sheet: string, expected: RegExp): void {
  assert.throws(
    () => readSheet(sheet),
    (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /synthetic/);
      return true;
    },
    sheet,
  );
}

test('a person edits plain YAML and never touches the version that it is for', () => {
  const sheet = draftSheet('stock', settings({ project, repositories }));
  assert.ok(sheet.includes('\n  project: |\n    version: 1\n    name: 在庫\n    # 担当は編集者\n'), sheet);
  assert.deepEqual(readSheet(edited(sheet, ['name: 在庫\n', 'name: 在庫管理\n'])), {
    base,
    files: { project: project.replace('在庫', '在庫管理'), repositories },
    reason: '表示名を直す',
  });
  const preview = 'c'.repeat(64);
  assert.equal(readSheet(edited(sheet), preview).preview, preview);
});

test('an unchanged text comes back exactly as it was', () => {
  for (const text of [
    'version: 1',
    'version: 1\n\n\n',
    '\n\n  indented: 1\nname: a\n',
    'a: 1  \nb: "\\t"\t\n   \n',
    '---\na: 1\n...\n',
    'a: 1\r\nb: 2\r\n',
    `# ${'長い行'.repeat(80)}\na: 'b'\n`,
    '%TAG\nkey: |\n  text\n\n  more\n',
    '\ufeffa: 1\n',
  ]) {
    const { files } = readSheet(edited(draftSheet('stock', settings({ project: text, repositories }))));
    assert.deepEqual(files, { project: text, repositories }, JSON.stringify(text));
  }
});

test('a file that cannot be sent back is left out with its reason and does not block the other one', () => {
  const withheld = { project: 'sacty.project.yaml に認証情報と見られる値があります\nfiles: 偽の項目' };
  for (const [shown, reason] of [
    [settings({ project }), /repositories\.yaml は、まだ Git にありません/],
    [settings({ project, repositories: '' }), /repositories\.yaml は、48 KiB 以内/],
    [settings({ project, repositories: `# ${'a'.repeat(48 * 1024)}` }), /repositories\.yaml は、48 KiB 以内/],
  ] as const) {
    const sheet = draftSheet('stock', shown);
    assert.match(sheet, reason);
    assert.deepEqual(readSheet(edited(sheet)).files, { project });
  }

  // The text of another service stays a comment, whatever it contains.
  const hidden = draftSheet('stock', settings({ repositories }, { withheld }));
  assert.match(hidden, /^# 控えに入れていないファイル: .*認証情報と見られる値.*\n# files: 偽の項目$/m);
  assert.deepEqual(readSheet(edited(hidden)).files, { repositories });
});

test('a file can be added even if there is none yet', () => {
  const sheet = draftSheet('stock', settings({}));
  refuses(edited(sheet), /変更後のファイルか、復元する版/);
  const added = edited(sheet, ['\nfiles:', '\nfiles:\n  project: |\n    version: 1\n    name: 在庫']);
  assert.deepEqual(readSheet(added).files, { project: 'version: 1\nname: 在庫\n' });
});

test('a restoration only names the version', () => {
  const restore = 'd'.repeat(40);
  const sheet = draftRestoration('stock', settings({ project }), restore);
  assert.doesNotMatch(sheet, /version: 1/);
  assert.deepEqual(readSheet(edited(sheet)), { base, restore, reason: '表示名を直す' });
});

test('a mistake is explained without the content', () => {
  const sheet = draftSheet('stock', settings({ project, repositories }));
  refuses(sheet, /変更の理由を240文字以内/);
  refuses(edited(sheet, [base, '']), /変更の元にした設定の版/);
  refuses(edited(sheet, ['reason:', 'by: synthetic\nreason:']), /by は未定義の項目/);
  refuses(edited(sheet, ['reason:', `preview: ${'c'.repeat(64)}\nreason:`]), /preview は未定義の項目/);
  refuses(edited(sheet, ['reason:', `restore: ${'d'.repeat(40)}\nreason:`]), /一方だけ/);
  // A blank text could mean that the file is to be deleted.
  refuses(`base: ${base}\nreason: 理由\nfiles:\n  project:\n`, /files\.project の値がありません/);
  refuses(`base: ${base}\nreason: 理由\nfiles:\n  project: |\n    a: 1\n synthetic\n`, /YAML の構文/);
  refuses(edited(sheet, ['name: 在庫', 'password: synthetic-value']), /認証情報と見られる値/);
  refuses('', /内容がありません|変更の元/);
});
