import { PULL_STATES } from '@/features/detail/labels';
import { lookup } from '@/lib/lookup';
import { approvesOnPull, type PullPhase, pullPhase, reviewsListed } from '@/lib/publication';
import type { Creator, Detail, Stage, TaskRow, TaskState } from '@/lib/types';

export type Tone = 'action' | 'active' | 'done' | 'published' | 'quiet';
export type Status = { label: string; tone: Tone };
export type Filter = 'all' | 'action' | 'active';
export type Sort = 'priority' | 'newest' | 'oldest';
export type ListQuery = { filter: Filter; sort: Sort; creator: string; term: string };
export type RowGroup = { heading: string; rows: TaskRow[] };

export const initialQuery: ListQuery = { filter: 'all', sort: 'priority', creator: 'all', term: '' };

const states: Record<TaskState, Status> = {
  delivered: { label: '成果あり', tone: 'done' },
  queued: { label: '待機中', tone: 'quiet' },
  running: { label: '進行中', tone: 'active' },
  cleaning: { label: '結果を保存中', tone: 'active' },
  stopping: { label: '停止処理中', tone: 'quiet' },
  paused: { label: '一時停止', tone: 'action' },
  blocked: { label: '要対応', tone: 'action' },
  proposal: { label: '提案を確認', tone: 'action' },
  ready: { label: '差分を確認', tone: 'action' },
  approved: { label: '承認済み', tone: 'done' },
  publishing: { label: 'PR 作成中', tone: 'active' },
  published: { label: 'PR 作成済み', tone: 'published' },
  canceled: { label: '取り消し済み', tone: 'quiet' },
};

// 作業環境の選択は短い準備なので、工程の名前を出さず「進行中」と示す。
const stages: Record<Exclude<Stage, 'choose'>, string> = {
  respond: '相談',
  plan: '要件・設計',
  replan: '分担の見直し',
  implement: '実装',
  verify: '検証',
  review: 'レビュー',
  observe: '観測',
  decide: '総合判断',
};

const waiting: readonly TaskState[] = ['proposal', 'blocked', 'ready', 'paused'];
const moving: readonly TaskState[] = ['queued', 'running', 'cleaning', 'stopping', 'publishing'];

/** 差分の承認を PR で行う依頼の扱い。人がマージするまでは確認待ちで、マージだけが完了になる。 */
const pullTones: Record<PullPhase, Tone> = {
  waiting: 'active',
  failed: 'action',
  overtaken: 'action',
  publishing: 'active',
  unconfirmed: 'action',
  open: 'action',
  changed: 'action',
  closed: 'action',
  merged: 'done',
  unknown: 'action',
};

function isStopped({ outputs }: TaskRow): boolean {
  const latest = outputs?.at(-1);
  return latest?.kind === 'trial' && Boolean(latest.withdrawn);
}

const isHeld = (row: TaskRow): boolean => ['ready', 'approved'].includes(row.state) && isStopped(row);

/** 納品を止めている間は PR を作らないので、作成を待つ段階とは扱わない。 */
const phaseOf = (row: TaskRow): PullPhase | null => (isHeld(row) ? null : pullPhase(row));

export function needsAction(row: TaskRow): boolean {
  const phase = phaseOf(row);
  return phase ? pullTones[phase] === 'action' : waiting.includes(row.state);
}

export function isRunning(row: TaskRow): boolean {
  const phase = phaseOf(row);
  return phase ? pullTones[phase] === 'active' : moving.includes(row.state);
}

/**
 * 検証後に PR を自動で作る依頼だと、差分ができる前から示すか。
 * 調査や相談だけで終わり得る工程と、終わった依頼には付けない。
 */
export function showsPullMethod(row: TaskRow): boolean {
  const ended = ['canceled', 'delivered'].includes(row.state);
  return approvesOnPull(row) && !ended && !['choose', 'respond'].includes(row.stage);
}

export function rowStatus(row: TaskRow): Status {
  if (isHeld(row)) return { label: '納品停止中', tone: 'action' };
  const phase = phaseOf(row);
  // 開いたままの PR は GitHub でマージできるので、確認待ちとだけ示して、止めた版のマージを促さない。
  if (phase === 'open' && isStopped(row)) return { label: '引き継ぎ停止中', tone: 'action' };
  if (phase) return { label: PULL_STATES[phase].label, tone: pullTones[phase] };
  // 工程の値は発行前と同じなので、差分を作り直しているように見せない。
  if (reviewsListed(row)) return { label: 'PR をレビュー中', tone: 'active' };
  const stage = lookup(stages, row.stage);
  if (row.state === 'running' && stage) return { label: `${stage}中`, tone: 'active' };
  return lookup(states, row.state) ?? { label: row.state, tone: 'quiet' };
}

function rank(row: TaskRow): number {
  if (needsAction(row)) return 0;
  return isRunning(row) ? 1 : 2;
}

export function sortRows(rows: TaskRow[], sort: Sort): TaskRow[] {
  return [...rows].sort((a, b) => {
    if (sort === 'oldest') return a.updated - b.updated;
    if (sort === 'newest') return b.updated - a.updated;
    return rank(a) - rank(b) || b.updated - a.updated;
  });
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

export function creatorOptions(rows: TaskRow[], me: Creator | null): { value: string; label: string }[] {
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
  if (rows.some((row) => !row.created_by)) options.push({ value: 'none', label: '作成者の記録なし' });
  return options;
}

export function countRows(rows: TaskRow[]): Record<Filter, number> {
  return {
    all: rows.length,
    action: rows.filter(needsAction).length,
    active: rows.filter(isRunning).length,
  };
}

export function visibleRows(rows: TaskRow[], query: ListQuery, me: Creator | null): TaskRow[] {
  const term = query.term.trim().toLowerCase();
  const matched = byCreator(rows, query.creator, me).filter((row) => {
    if (query.filter === 'action' && !needsAction(row)) return false;
    if (query.filter === 'active' && !isRunning(row)) return false;
    const issue = row.issue ? `#${row.issue}` : '';
    return [row.title, row.project, row.backend, row.id, issue, row.created_by?.name ?? '']
      .join(' ')
      .toLowerCase()
      .includes(term);
  });
  return sortRows(matched, query.sort);
}

// 見出しは、状態が混ざる「すべて」を優先順に並べたときだけ付ける。
export function groupRows(rows: TaskRow[], query: ListQuery): RowGroup[] {
  if (query.filter !== 'all' || query.sort !== 'priority' || rows.length < 3) {
    return rows.length ? [{ heading: '', rows }] : [];
  }
  return ['確認待ち', '進行中', 'その他']
    .map((heading, index) => ({ heading, rows: rows.filter((row) => rank(row) === index) }))
    .filter((group) => group.rows.length > 0);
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

export function relativeTime(time: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes === 0) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}時間前`;
  return new Date(time).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' });
}

export function classes(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
