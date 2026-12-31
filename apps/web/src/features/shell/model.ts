import { projectLabel, projectNames } from '@/lib/projects';
import type { Catalog, Creator, Detail, StandingGroup, TaskRow } from '@/lib/types';
import { groupNames, groupOf, groups } from './standing';

export type Filter = 'all' | StandingGroup;
export type Sort = 'newest' | 'oldest';
/** project は登録名。空ならすべてのプロジェクト。 */
export type ListQuery = { project: string; filter: Filter; sort: Sort; creator: string; term: string };
export type RowGroup = { group: StandingGroup; rows: TaskRow[] };
type Option = { value: string; label: string };

export const initialQuery: ListQuery = {
  project: '',
  filter: 'all',
  sort: 'newest',
  creator: 'all',
  term: '',
};

/** 更新の順。 */
export const sortNames: Readonly<Record<Sort, string>> = { newest: '新しい順', oldest: '古い順' };

export function sortRows(rows: TaskRow[], sort: Sort): TaskRow[] {
  const direction = sort === 'oldest' ? 1 : -1;
  return [...rows].sort((a, b) => direction * (a.updated - b.updated));
}

// 同じ id でも認証元が違えば別人として扱う。
export function creatorKey(creator: Creator): string {
  return JSON.stringify([creator.source, creator.id]);
}

// 共有トークンは複数人が使えるので、「自分」とは言えない。
function personOf(me: Creator | null): Creator | null {
  return me?.source === 'service' ? null : me;
}

export function isMine(row: TaskRow, me: Creator | null): boolean {
  const person = personOf(me);
  return Boolean(person && row.created_by && creatorKey(row.created_by) === creatorKey(person));
}

export function connectionSummary(me: Creator | null): string {
  if (!me) return '利用者を確認できていません。';
  if (me.source === 'service') return '共有トークンで接続しています。利用者本人は確認していません。';
  if (me.source === 'oidc') return `${me.name} としてログインしています。`;
  return `${me.name} として接続しています。`;
}

// 識別子は長いので、同名の人を見分けられる長さだけを添える。
function nameWithId({ id, name }: Creator): string {
  return `${name}（${id.slice(0, 8)}）`;
}

export function creatorTitle(creator: Creator): string {
  return `作成者　${creator.source === 'oidc' ? nameWithId(creator) : creator.name}`;
}

export function byCreator(rows: TaskRow[], creator: string, me: Creator | null): TaskRow[] {
  if (creator === 'all') return rows;
  if (creator === 'mine') return rows.filter((row) => isMine(row, me));
  if (creator === 'none') return rows.filter((row) => !row.created_by);
  return rows.filter((row) => row.created_by && creatorKey(row.created_by) === creator);
}

export function creatorOptions(rows: TaskRow[], me: Creator | null): Option[] {
  const others = new Map<string, Creator>();
  for (const row of rows) {
    if (row.created_by && !isMine(row, me)) others.set(creatorKey(row.created_by), row.created_by);
  }
  const names = [...others.values()].map((creator) => creator.name);
  const options = [{ value: 'all', label: '全員' }];
  const person = personOf(me);
  if (person) options.push({ value: 'mine', label: `自分（${person.name}）` });
  for (const [value, creator] of [...others].sort(([, a], [, b]) => a.name.localeCompare(b.name, 'ja'))) {
    const repeated = names.filter((name) => name === creator.name).length > 1;
    options.push({ value, label: repeated ? nameWithId(creator) : creator.name });
  }
  if (rows.some((row) => !row.created_by)) options.push({ value: 'none', label: '記録なし' });
  return options;
}

/** 狭い画面で畳む作成者と並び順のうち、初めの設定から変えたもの。なければ空。 */
export function conditionNote({ creator, sort }: ListQuery, creators: Option[]): string {
  const chosen = creators.find(({ value }) => value === creator);
  const parts = [
    creator !== initialQuery.creator && chosen && `作成者 ${chosen.label}`,
    sort !== initialQuery.sort && sortNames[sort],
  ];
  return parts.filter(Boolean).join('、');
}

/** 登録を外したプロジェクトの依頼と、今の選択も選べるようにする。 */
export function projectOptions(catalog: Catalog, rows: TaskRow[], chosen: string): Option[] {
  const listed = projectNames(catalog);
  const rest = new Set([...rows.map((row) => row.project), chosen]);
  for (const name of ['', ...listed]) rest.delete(name);
  return [...listed, ...[...rest].sort()].map((name) => ({ value: name, label: projectLabel(catalog, name) }));
}

/** 選んでいた作成者の依頼がなくなったら、何も出ない一覧にせず全員に戻す。 */
export function settleQuery(query: ListQuery, rows: TaskRow[], me: Creator | null): ListQuery {
  const known = creatorOptions(rows, me).some((option) => option.value === query.creator);
  return known ? query : { ...query, creator: 'all' };
}

export function visibleRows(rows: TaskRow[], query: ListQuery, me: Creator | null): TaskRow[] {
  const term = query.term.trim().toLowerCase();
  const matched = byCreator(rows, query.creator, me).filter((row) => {
    if (query.project && row.project !== query.project) return false;
    if (query.filter !== 'all' && groupOf(row) !== query.filter) return false;
    const issue = row.issue ? `#${row.issue}` : '';
    return [row.title, row.project, row.backend, row.id, issue, row.created_by?.name ?? '']
      .join(' ')
      .toLowerCase()
      .includes(term);
  });
  return sortRows(matched, query.sort);
}

/** 検索語か作成者で絞っているか。 */
export const isSearching = ({ term, creator }: ListQuery): boolean => term.trim() !== '' || creator !== 'all';

/** 探していないときは、空でも確認待ちを出し、確認が要る依頼がないと分かるようにする。 */
export function groupRows(rows: TaskRow[], query: ListQuery): RowGroup[] {
  const { filter } = query;
  return groups
    .filter((group) => filter === 'all' || group === filter)
    .map((group) => ({ group, rows: rows.filter((row) => groupOf(row) === group) }))
    .filter(
      ({ group, rows: found }) =>
        found.length > 0 || group === filter || (group === 'attention' && !isSearching(query)),
    );
}

const isWaiting = (row: TaskRow): boolean => groupOf(row) === 'attention';

/**
 * 「次の確認へ」でたどる、確認待ちの id の並び。回答すると区分も更新の順も変わるので、
 * 開いたときの並びを、一覧に戻るまで変えない。current は開いている依頼で、一覧では null。
 */
export function attentionOrder(order: string[], rows: TaskRow[], current: string | null): string[] {
  if (current === null) return order.length ? [] : order;
  if (order.includes(current)) return order;
  const waiting = rows.filter(isWaiting).map(({ id }) => id);
  return waiting.includes(current) ? waiting : order;
}

/** 並びで今の依頼より後にある、まだ確認待ちの依頼。最後まで来たら先頭に戻り、ほかになければ null。 */
export function nextAttention(
  rows: TaskRow[],
  current: string,
  order: string[] = attentionOrder([], rows, current),
): TaskRow | null {
  const waiting = rows.filter((row) => isWaiting(row) && row.id !== current);
  const known = new Map(waiting.map((row) => [row.id, row]));
  const later = order.slice(order.indexOf(current) + 1).map((id) => known.get(id));
  return later.find(Boolean) ?? waiting[0] ?? null;
}

/** 読み込んでいない依頼があるうちは、「ない」と言い切らない。 */
export function emptyNote(query: ListQuery, group: StandingGroup | null, complete: boolean): string {
  const where = complete ? '' : '読み込んだ範囲には、';
  if (isSearching(query)) return `${where}条件に合う依頼がありません。`;
  if (!group) return `${where}このプロジェクトの依頼がありません。`;
  if (group !== 'attention') return `${where}「${groupNames[group]}」の依頼がありません。`;
  return `${where}確認が必要な依頼がありません。必要になると、ここに表示します。`;
}

/** 件数、検索、絞り込みが及ぶ範囲。until より古い依頼は、まだ読み込んでいない。 */
export function rangeNote(count: number, until: number | null): string {
  if (until === null) return `すべての依頼 ${count} 件を読み込みました。`;
  return `件数と検索の対象は、${fullStamp(until)} 以降に更新された ${count} 件だけです。`;
}

// 参照元は間接の場合もあるため、どれかの成果の版が動いたら詳細を取り直す。
export function referencesChanged(detail: Detail, before: TaskRow[], after: TaskRow[]): boolean {
  if (!detail.task.input.from?.length) return false;
  const versions = (rows: TaskRow[]) =>
    JSON.stringify(
      rows
        .filter((row) => row.outputs?.length)
        .map((row) => [row.id, row.outputs])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
  return versions(before) !== versions(after);
}

export function stamp(time: number): string {
  return new Date(time).toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** 古い依頼も並ぶところで使う。 */
export function fullStamp(time: number): string {
  return `${new Date(time).getFullYear()}/${stamp(time)}`;
}

export function relativeTime(time: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes === 0) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}時間前`;
  const date = new Date(time);
  const day = date.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });
  return date.getFullYear() === new Date(now).getFullYear() ? day : `${date.getFullYear()}/${day}`;
}

export function classes(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
