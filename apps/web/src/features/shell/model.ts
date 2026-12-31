import { locale, read, say, text, type Text } from '@/lib/locale';
import { searchNames, shownName } from '@/lib/people';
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

/** ブラウザーのタブに出す題名。依頼の題名は訳さない。 */
export const pageTitle = (name?: string): string =>
  name ? `${name} · Sacty` : say('Sacty · ソフトウェアファクトリー', 'Sacty · Software factory');

/** 更新の順。 */
export const sortNames: Readonly<Record<Sort, Text>> = {
  newest: text('新しい順', 'Newest first'),
  oldest: text('古い順', 'Oldest first'),
};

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
  if (!me) return say('利用者を確認できていません。', 'Sacty has not confirmed who you are.');
  const { source } = me;
  const name = shownName(me);
  if (source === 'service') {
    return say(
      '共有トークンで接続しています。利用者本人は確認していません。',
      'Connected with a shared token, which does not identify who you are.',
    );
  }
  if (source === 'oidc') return say(`${name} としてログインしています。`, `Signed in as ${name}.`);
  return say(`${name} として接続しています。`, `Connected as ${name}.`);
}

// 識別子は長いので、同名の人を見分けられる長さだけを添える。
function nameWithId(creator: Creator): string {
  const name = shownName(creator);
  const short = creator.id.slice(0, 8);
  return say(`${name}（${short}）`, `${name} (${short})`);
}

export function creatorTitle(creator: Creator): string {
  const name = creator.source === 'oidc' ? nameWithId(creator) : shownName(creator);
  return say(`作成者　${name}`, `Created by ${name}`);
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
  const names = [...others.values()].map(shownName);
  const options = [{ value: 'all', label: say('全員', 'Everyone') }];
  const person = personOf(me);
  if (person) {
    const name = shownName(person);
    options.push({ value: 'mine', label: say(`自分（${name}）`, `Me (${name})`) });
  }
  // 言語を切り替えても選択肢の順が変わらないよう、記録された名前で並べる。
  for (const [value, creator] of [...others].sort(([, a], [, b]) => a.name.localeCompare(b.name, 'ja'))) {
    const shown = shownName(creator);
    const repeated = names.filter((name) => name === shown).length > 1;
    options.push({ value, label: repeated ? nameWithId(creator) : shown });
  }
  if (rows.some((row) => !row.created_by)) {
    options.push({ value: 'none', label: say('記録なし', 'Not recorded') });
  }
  return options;
}

/** 狭い画面で畳む作成者と並び順のうち、初めの設定から変えたもの。なければ空。 */
export function conditionNote({ creator, sort }: ListQuery, creators: Option[]): string {
  const chosen = creators.find(({ value }) => value === creator);
  const parts = [
    creator !== initialQuery.creator && chosen && say(`作成者 ${chosen.label}`, `Creator: ${chosen.label}`),
    sort !== initialQuery.sort && read(sortNames[sort]),
  ];
  return parts.filter(Boolean).join(say('、', ' · '));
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
    const names = row.created_by ? searchNames(row.created_by) : [];
    return [row.title, row.project, row.backend, row.id, issue, ...names]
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
  const none = (ja: string, en: string) =>
    complete
      ? say(`${ja}がありません。`, `${en}.`)
      : say(`読み込んだ範囲には、${ja}がありません。`, `${en} among those loaded so far.`);
  if (isSearching(query)) return none('条件に合う依頼', 'No matching tasks');
  if (!group) return none('このプロジェクトの依頼', 'No tasks in this project');
  if (group !== 'attention') {
    const { ja, en } = groupNames[group];
    return none(`「${ja}」の依頼`, `No tasks under “${en}”`);
  }
  const later = say('必要になると、ここに表示します。', ' They will appear here when they do.');
  return none('確認が必要な依頼', 'No tasks need attention') + later;
}

/** 英語の文の中で使う依頼の件数。 */
const tasks = (count: number): string => (count === 1 ? '1 task' : `${count} tasks`);

export const shownNote = (count: number): string =>
  say(`${count} 件を表示しています`, `Showing ${tasks(count)}`);

/** 件数、検索、絞り込みが及ぶ範囲。until より古い依頼は、まだ読み込んでいない。 */
export function rangeNote(count: number, until: number | null): string {
  if (until === null) {
    return say(`すべての依頼 ${count} 件を読み込みました。`, `All tasks are loaded (${count}).`);
  }
  const since = fullStamp(until);
  return say(
    `件数と検索の対象は、${since} 以降に更新された ${count} 件だけです。`,
    `Counts and search cover only the ${tasks(count)} updated since ${since}.`,
  );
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

// 英語では、月と日を取り違えないように月を名前で書く。真夜中を 24 時と書かないよう、時刻の数え方も指定する。
const englishDay = { month: 'short', day: 'numeric' } as const;
const englishTime = { ...englishDay, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;

export function stamp(time: number): string {
  if (locale() === 'en') return new Date(time).toLocaleString('en-US', englishTime);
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
  const date = new Date(time);
  if (locale() === 'en') return date.toLocaleString('en-US', { ...englishTime, year: 'numeric' });
  return `${date.getFullYear()}/${stamp(time)}`;
}

/** 英語は「Updated」に続けて読む形にする。 */
export function relativeTime(time: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  const hours = Math.floor(minutes / 60);
  if (minutes === 0) return say('たった今', 'just now');
  if (minutes < 60) return say(`${minutes}分前`, `${minutes} min ago`);
  if (minutes < 1440) return say(`${hours}時間前`, `${hours} hr ago`);
  const date = new Date(time);
  const year = date.getFullYear();
  const thisYear = year === new Date(now).getFullYear();
  if (locale() === 'en') {
    return date.toLocaleDateString('en-US', thisYear ? englishDay : { ...englishDay, year: 'numeric' });
  }
  const day = date.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });
  return thisYear ? day : `${year}/${day}`;
}

export function classes(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
