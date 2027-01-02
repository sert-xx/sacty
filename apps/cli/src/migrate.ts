import { randomUUID } from 'node:crypto';
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { configGeneration, migrationPlan, type Mapping } from '@sacty/config/migrate-v1';
import { promptContexts } from './migrate-context.js';
import { invalid } from './extra/arguments.js';
import { terminalText } from './extra/output.js';

export const migrationUsage =
  'migrate-v1 [--apply] [--map ID 登録名 定義のGitURL]...\n~/.sacty/config.yaml の登録案を表示します。--apply のときだけ元のファイルをバックアップして置き換えます。コンテキスト未登録時は対話端末で定義を作成するか選べます。Git への送信はありません。v1 を停止してから実行してください。\n';

function options(args: string[]) {
  const overrides = new Map<string, Mapping>();
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply' && !apply) {
      apply = true;
      continue;
    }
    if (args[i] !== '--map') throw invalid(migrationUsage);
    const id = args[++i],
      name = args[++i],
      url = args[++i];
    if (!id || !name || !url || overrides.has(id)) throw invalid(migrationUsage);
    overrides.set(id, { name, url });
  }
  return { overrides, apply };
}

function original(file: string) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > 4 * 1024 * 1024) throw new Error();
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const check = fstatSync(fd);
    if (check.ino !== info.ino || check.dev !== info.dev) throw new Error();
    return { info, bytes: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}

function save(file: string, data: Buffer | string) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    // Only remove a file we created exclusively in this call.
    unlinkSync(file);
    throw error;
  }
}

function replace(file: string, before: ReturnType<typeof original>, yaml: string) {
  const unique = randomUUID();
  const backup = file + '.v1.' + unique + '.bak';
  const temp = file + '.' + unique + '.tmp';
  let staged = false,
    backedUp = false;
  try {
    save(backup, before.bytes);
    backedUp = true;
    save(temp, yaml);
    staged = true;
    const current = original(file);
    if (
      current.info.ino !== before.info.ino ||
      current.info.dev !== before.info.dev ||
      !current.bytes.equals(before.bytes)
    )
      throw new Error();
    renameSync(temp, file);
    staged = false;
    return backup;
  } catch {
    const kept = backedUp ? ' 元の設定のバックアップは ' + terminalText(backup) + ' にあります。' : '';
    throw invalid('バックアップまたは保存に失敗しました。設定の変更と書き込み権限を確認してください。' + kept);
  } finally {
    if (staged) unlinkSync(temp);
  }
}

async function readProjects(path: string) {
  try {
    if (!lstatSync(path).isFile()) throw new Error();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db
        .prepare('SELECT id, definition FROM projects ORDER BY id')
        .all()
        .map((row) => {
          if (typeof row.id !== 'string' || typeof row.definition !== 'string') throw new Error();
          return { id: row.id, definition: row.definition };
        });
    } finally {
      db.close();
    }
  } catch {
    throw invalid('~/.sacty/sacty.db のプロジェクトを読み取れません。v1.31.0 の DB と権限を確認してください。');
  }
}

export async function migrateV1(
  args: string[],
  env: NodeJS.ProcessEnv,
  write: (text: string) => void,
  interactive?: AbortSignal,
) {
  const { overrides, apply } = options(args);
  if (!env.HOME || !isAbsolute(env.HOME)) throw invalid('HOME を確認してください。');
  const home = join(env.HOME, '.sacty');
  const file = join(home, 'config.yaml');
  let before;
  try {
    if (!lstatSync(home).isDirectory()) throw new Error();
    before = original(file);
    if (configGeneration(new TextDecoder('utf-8', { fatal: true }).decode(before.bytes)) === 'v2') {
      write('すでに projects 形式です。変更していません。\n');
      return;
    }
  } catch {
    throw invalid(
      '~/.sacty/config.yaml を v1.31.0 の設定として確認できません。形式、権限、リンクを確認してください。',
    );
  }
  const rows = await readProjects(join(home, 'sacty.db'));
  if (interactive && !(await promptContexts(rows, home, overrides, write, interactive))) {
    const notice = '未登録のプロジェクトがあります。~/.sacty/config.yaml は変更していません。';
    if (apply) throw invalid(notice);
    write(notice + '\n');
    return;
  }
  let plan;
  try {
    plan = migrationPlan(rows, overrides);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : '変換できません。');
  }
  const { yaml, summary } = plan;
  const lines = [
    '旧 ID → 登録名 → 定義の Git',
    ...summary,
    yaml,
    '移すのは登録名と Git URL のみです。認証、作業環境、対象、履歴は移しません。各 Git の sacty.project.yaml と repositories.yaml、運用設定を確認してください。',
  ];
  if (env.SACTY_CONFIG || env.SACTY_PROJECTS_JSON)
    lines.push('環境変数による登録が優先されています。移行した設定を使うには指定を解除してください。');
  if (apply) {
    if (interactive) {
      const current = await readProjects(join(home, 'sacty.db'));
      if (interactive.aborted || JSON.stringify(current) !== JSON.stringify(rows))
        throw invalid('入力中に中断またはプロジェクトの変更がありました。再実行してください。');
    }
    const backup = replace(file, before, yaml);
    lines.push('バックアップ ' + backup, '~/.sacty/config.yaml を更新しました。');
  } else lines.push('プレビューのみ。v1 を停止し、内容を確認後に --apply を加えて実行してください。');
  write(terminalText(lines.join('\n') + '\n'));
}
