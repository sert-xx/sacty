import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';

/**
 * 保存先に文字列が残っていれば、その表と列の名前を返す。原本は圧縮されていて、
 * ファイルをそのまま検索しても見つからないため、展開して調べる。
 */
export function findInJournal(file: string, wanted: string): string[] {
  const db = new DatabaseSync(file);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const places = tables.flatMap(({ name }) =>
      db
        .prepare(`SELECT * FROM "${String(name)}"`)
        .all()
        .flatMap((row) => Object.entries(row))
        .filter(([, value]) => readable(value).includes(wanted))
        .map(([column]) => `${String(name)}.${column}`),
    );
    return [...new Set(places)];
  } finally {
    db.close();
  }
}

function readable(value: unknown): string {
  if (!(value instanceof Uint8Array)) return String(value);
  try {
    return gunzipSync(value).toString();
  } catch {
    return Buffer.from(value).toString();
  }
}
