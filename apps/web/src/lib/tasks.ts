import type { DamagedTask, OlderTasks, TaskPosition, TaskRow } from './types';

export type TaskEntry = TaskRow | DamagedTask;

/** GET /api/tasks が返す上限。これより少なければ、すべての依頼が入っている。 */
export const listLimit = 500;

/** 更新が新しい側から切れ目なく読み込んだ範囲。next は続きの位置で、最後まで読んだら null。 */
export interface TaskRange {
  entries: TaskEntry[];
  next: TaskPosition | null;
}

/** 保存内容が壊れたタスクには題名も工程もないので、依頼の一覧に混ぜずに分ける。 */
export function splitTasks(entries: readonly TaskEntry[]): {
  rows: TaskRow[];
  damaged: DamagedTask[];
} {
  const rows: TaskRow[] = [];
  const damaged: DamagedTask[] = [];
  for (const entry of entries) {
    if ('damaged' in entry) damaged.push(entry);
    else rows.push(entry);
  }
  return { rows, damaged };
}

/**
 * 定期取得した一覧を、読み込み済みの範囲に重ねる。更新された依頼は必ず一覧の側に入るので、
 * 押し出された行と、読み込んだ古い行はそのまま使える。
 *
 * ordered は、範囲のすべてを受け取った後に頼んだ一覧かどうか。そうなら、版が小さくても一覧の側を使う。
 * 保存先を復元すると、版が戻ることがある。
 */
export function withLatest(range: TaskRange | null, latest: TaskEntry[], ordered = false): TaskRange {
  if (latest.length < listLimit) return { entries: latest, next: null };
  const known = new Map(range?.entries.map(({ id, revision }) => [id, revision]));
  if (range && latest.some(({ id, revision }) => known.get(id) === revision)) {
    return { entries: combine(range.entries, latest, ordered), next: range.next };
  }
  // 前と 1 件も重ならなければ、間に読んでいない依頼があり得る。つながっているように見せない。
  const last = latest[latest.length - 1];
  return { entries: latest, next: { updated: last.updated, id: last.id } };
}

export function withOlder(range: TaskRange, older: OlderTasks): TaskRange {
  return { entries: combine(range.entries, older.rows), next: older.next ?? null };
}

export function olderPath({ updated, id }: TaskPosition): string {
  return `/api/older-tasks?${new URLSearchParams({ updated: String(updated), id })}`;
}

/**
 * 1 件ごとに新しい版を残す。時間だけで変わる状況もあるので、同じ版なら後から読んだ方を使う。
 * ordered なら after の方が必ず新しいので、版を比べない。
 */
function combine(before: TaskEntry[], after: TaskEntry[], ordered = false): TaskEntry[] {
  const entries = new Map(before.map((entry) => [entry.id, entry]));
  for (const entry of after) {
    const held = entries.get(entry.id);
    if (ordered || !held || held.revision <= entry.revision) entries.set(entry.id, entry);
  }
  return [...entries.values()].sort((a, b) => b.updated - a.updated || (a.id < b.id ? 1 : -1));
}
