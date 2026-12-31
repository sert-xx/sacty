import { RefreshCw, Search } from 'lucide-react';
import type { Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Creator, DamagedTask, TaskRow } from '@/lib/types';
import {
  byCreator,
  classes,
  countRows,
  creatorOptions,
  creatorTitle,
  groupRows,
  initialQuery,
  isMine,
  relativeTime,
  rowStatus,
  showsPullMethod,
  stamp,
  visibleRows,
  type Filter,
  type ListQuery,
  type Sort,
  type Tone,
} from './model';

const filters: { value: Filter; label: string }[] = [
  { value: 'all', label: 'すべて' },
  { value: 'action', label: '要確認' },
  { value: 'active', label: '進行中' },
];

const sorts: { value: Sort; label: string }[] = [
  { value: 'priority', label: '確認が必要な順' },
  { value: 'newest', label: '更新が新しい順' },
  { value: 'oldest', label: '更新が古い順' },
];

const dots: Record<Tone, string> = {
  action: 'bg-amber-500',
  active: 'bg-sky-600',
  done: 'bg-emerald-600',
  published: 'bg-violet-600',
  quiet: 'bg-slate-400',
};

const selectStyle = 'h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-base md:text-xs';

type Props = {
  rows: TaskRow[];
  damaged: DamagedTask[];
  me: Creator | null;
  loaded: boolean;
  selected: string | null;
  concurrency: number | undefined;
  query: ListQuery;
  now: number;
  searchRef: Ref<HTMLInputElement>;
  onQuery: (query: ListQuery) => void;
  onSelect: (id: string) => void;
  onRefresh: () => void;
};

export function TaskList(props: Props) {
  const { rows, damaged, me, loaded, selected, concurrency, now, searchRef } = props;
  const { onQuery, onSelect, onRefresh } = props;
  const creators = creatorOptions(rows, me);
  // 選んでいた作成者の依頼がなくなったら、何も出ない一覧にせず全員に戻す。
  const known = creators.some((option) => option.value === props.query.creator);
  const query = known ? props.query : { ...props.query, creator: 'all' };
  const counts = countRows(byCreator(rows, query.creator, me));
  const visible = visibleRows(rows, query, me);

  return (
    <>
      <div className="grid shrink-0 gap-2.5 border-b px-4 pt-3 pb-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm">依頼</h2>
          <Button id="refresh" variant="ghost" size="icon-sm" title="再読み込み" onClick={onRefresh}>
            <RefreshCw aria-hidden="true" />
            <span className="sr-only">再読み込み</span>
          </Button>
        </div>
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            id="search"
            type="search"
            autoComplete="off"
            aria-label="依頼を検索"
            aria-keyshortcuts="/"
            placeholder="タイトル、対象、作成者"
            value={query.term}
            onChange={(event) => onQuery({ ...query, term: event.target.value })}
            className="pl-8"
          />
        </div>
        <fieldset id="filters" className="flex min-w-0 gap-1">
          <legend className="sr-only">状態で絞り込む</legend>
          {filters.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              data-filter={value}
              aria-pressed={query.filter === value}
              onClick={() => onQuery({ ...query, filter: value })}
              className={classes(
                'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-xs whitespace-nowrap',
                query.filter === value
                  ? 'bg-accent font-semibold text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted',
              )}
            >
              {label}
              <span className="tabular-nums">{counts[value]}</span>
            </button>
          ))}
        </fieldset>
        <div className="flex gap-2">
          {creators.length > 1 && (
            <select
              name="creator"
              aria-label="作成者で絞り込む"
              value={query.creator}
              onChange={(event) => onQuery({ ...query, creator: event.target.value })}
              className={selectStyle}
            >
              {creators.map(({ value, label }) => (
                <option key={value} value={value}>
                  {value === 'all' ? '作成者　全員' : label}
                </option>
              ))}
            </select>
          )}
          <select
            name="sort"
            aria-label="並び順"
            value={query.sort}
            onChange={(event) => {
              const sort = sorts.find((option) => option.value === event.target.value);
              if (sort) onQuery({ ...query, sort: sort.value });
            }}
            className={selectStyle}
          >
            {sorts.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <nav id="task-list" tabIndex={-1} aria-label="依頼を選択" className="min-h-0 flex-1 overflow-y-auto">
        {/* 絞り込みの結果にかかわらず出す。題名がないので、開ける依頼としては並べない。 */}
        {damaged.length > 0 && (
          <section id="damaged-tasks" className="border-b border-l-2 border-l-amber-500 px-4 py-3 text-xs">
            <h3 className="font-semibold">保存内容が壊れたタスク {damaged.length} 件</h3>
            <ul className="mt-1 grid gap-2">
              {damaged.map((task) => (
                <li key={task.id} className="wrap-anywhere">
                  {task.damaged}
                </li>
              ))}
            </ul>
          </section>
        )}
        {groupRows(visible, query).map((group) => (
          <section key={group.heading}>
            {group.heading && <h3 className="px-4 pt-4 pb-1 text-xs text-muted-foreground">{group.heading}</h3>}
            <ul className="divide-y">
              {group.rows.map((row) => (
                <li key={row.id}>
                  <Row
                    row={row}
                    mine={isMine(row, me)}
                    current={row.id === selected}
                    now={now}
                    onSelect={onSelect}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {visible.length === 0 && (rows.length > 0 || damaged.length === 0) && (
          <div className="grid justify-items-start gap-2 px-4 py-6 text-muted-foreground">
            <p>{emptyMessage(loaded, rows.length)}</p>
            {rows.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => onQuery(initialQuery)}>
                絞り込みを解除
              </Button>
            )}
          </div>
        )}
      </nav>

      <p className="flex shrink-0 justify-between border-t px-4 py-2 text-xs text-muted-foreground">
        <span>実行中 {countRows(rows).active} 件</span>
        <span>並列上限 {concurrency ?? '—'}</span>
      </p>
    </>
  );
}

function emptyMessage(loaded: boolean, total: number): string {
  if (!loaded) return '依頼を読み込んでいます…';
  return total ? '該当する依頼がありません。' : 'まだ依頼はありません。';
}

type RowProps = {
  row: TaskRow;
  mine: boolean;
  current: boolean;
  now: number;
  onSelect: (id: string) => void;
};

function Row({ row, mine, current, now, onSelect }: RowProps) {
  const status = rowStatus(row);
  return (
    <button
      type="button"
      data-task={row.id}
      aria-current={current}
      onClick={() => onSelect(row.id)}
      className={classes(
        'task-row relative grid w-full gap-1 px-4 py-2.5 text-left focus-visible:-outline-offset-2',
        current ? 'bg-accent' : 'hover:bg-muted',
      )}
    >
      {current && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-primary" />}
      <span
        className={classes(
          'line-clamp-2 leading-snug',
          current ? 'font-semibold text-accent-foreground' : 'font-medium',
        )}
      >
        {row.title}
      </span>
      <span className="flex items-center justify-between gap-2 text-xs">
        <span className="row-status flex items-center gap-1.5">
          <span aria-hidden="true" className={classes('size-2 shrink-0 rounded-full', dots[status.tone])} />
          {status.label}
          {showsPullMethod(row) && (
            <span
              title="差分の承認は、自動で作成する GitHub の PR で行います"
              className="rounded border px-1 whitespace-nowrap text-muted-foreground"
            >
              PR 方式
            </span>
          )}
        </span>
        <time
          dateTime={new Date(row.updated).toISOString()}
          title={stamp(row.updated)}
          className="shrink-0 text-muted-foreground"
        >
          {relativeTime(row.updated, now)}
        </time>
      </span>
      <span className="flex justify-between gap-3 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {row.project}
          {row.issue > 0 && ` #${row.issue}`}
        </span>
        {row.created_by && (
          <span className="max-w-1/2 min-w-0 truncate" title={creatorTitle(row.created_by)}>
            <span className="sr-only">作成者　</span>
            {row.created_by.name}
            {mine && '（自分）'}
          </span>
        )}
      </span>
    </button>
  );
}
