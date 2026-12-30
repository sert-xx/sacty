import type { DamagedTask, TaskRow } from './types';

/** 保存内容が壊れたタスクには題名も工程もないので、依頼の一覧に混ぜずに分ける。 */
export function splitTasks(entries: readonly (TaskRow | DamagedTask)[]): {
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
