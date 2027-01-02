import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { missingContexts, type LegacyRow, type Mapping } from '@sacty/config/migrate-v1';
import { draftNewContext, draftRegistration } from '@sacty/config/project-export';
import { invalid } from './extra/arguments.js';
import { terminalText } from './extra/output.js';

type Missing = ReturnType<typeof missingContexts>[number];
type Ask = (prompt: string) => Promise<string>;

function createDraft(home: string, item: Missing, write: (text: string) => void) {
  let draft;
  try {
    draft = draftNewContext(item.display, item.targets);
  } catch {
    throw invalid(item.name + ' の作業対象を変換できません。v1 の対象設定を確認してください。');
  }
  const project = draft.files.project;
  if (!project) throw invalid(item.name + ' の表示名を確認してください。');
  const folder = mkdtempSync(join(home, 'context-' + item.name + '-'));
  const options = { mode: 0o600, flag: 'wx' };
  writeFileSync(join(folder, 'sacty.project.yaml'), project, options);
  writeFileSync(join(folder, 'repositories.yaml'), draft.files.repositories, options);
  write(
    terminalText(
      [
        '定義を作成しました（作業対象 ' + draft.repositories.length + ' 件） ' + folder,
        ...draft.open.map((issue) => '要確認　' + issue.message),
        '作業環境と検証条件を確認し、2 ファイルを専用 Git の既定ブランチ直下に置いてください。',
        'その後、再実行して「既存の Git」を選んでください。',
        '',
      ].join('\n'),
    ),
  );
}

export async function resolveContexts(
  items: Missing[],
  home: string,
  overrides: Map<string, Mapping>,
  ask: Ask,
  write: (text: string) => void,
) {
  let pending = false;
  for (const item of items) {
    const title = terminalText(item.display.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' '));
    write('「' + title + '」(' + item.id + ') にプロジェクトコンテキストがありません。\n');
    for (;;) {
      const choice = (
        await ask('作成しますか？ [y] ローカルに定義を作成  [g] 既存の Git を指定  [Enter] 保留  [q] 中止 > ')
      )
        .trim()
        .toLowerCase();
      if (choice === 'q') throw invalid('移行を中止しました。登録設定は変更していません。');
      if (['y', 'yes'].includes(choice)) createDraft(home, item, write);
      else if (choice === 'g') {
        const url = (await ask('定義の Git URL（認証情報を含めないでください。空欄で戻る）> ')).trim();
        if (!url) continue;
        try {
          overrides.set(item.id, draftRegistration(item.name, url));
        } catch {
          write('使用できない Git URL です。再度選択してください。\n');
          continue;
        }
        break;
      } else if (!['', 'n', 'no'].includes(choice)) continue;
      pending = true;
      break;
    }
  }
  return !pending;
}

export async function promptContexts(
  rows: LegacyRow[],
  home: string,
  overrides: Map<string, Mapping>,
  write: (text: string) => void,
  signal: AbortSignal,
) {
  const items = missingContexts(rows, overrides);
  if (!items.length) return true;
  const reader = createInterface({ input: process.stdin, output: process.stdout, signal });
  reader.on('SIGINT', () => reader.close());
  const lines = reader[Symbol.asyncIterator]();
  const ask = async (prompt: string) => {
    reader.setPrompt(prompt);
    reader.prompt();
    const line = await lines.next();
    if (line.done || signal.aborted) throw invalid('移行を中止しました。登録設定は変更していません。');
    return line.value;
  };
  try {
    return await resolveContexts(items, home, overrides, ask, write);
  } finally {
    reader.close();
  }
}
