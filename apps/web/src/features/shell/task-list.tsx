import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePause,
  Clock,
  FileText,
  GitPullRequest,
  type LucideIcon,
  MessageCircleQuestion,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { read, say, text, type Text } from '@/lib/locale';
import { shownName } from '@/lib/people';
import type { Creator, DamagedTask, TaskRow } from '@/lib/types';
import {
  classes,
  conditionNote,
  creatorOptions,
  creatorTitle,
  emptyNote,
  type Filter,
  fullStamp,
  groupRows,
  initialQuery,
  isMine,
  isSearching,
  type ListQuery,
  rangeNote,
  relativeTime,
  type RowGroup,
  shownNote,
  type Sort,
  sortNames,
  visibleRows,
} from './model';
import { searchOf } from './route';
import { closedNote, groupNames, groupOf, groups, guideOf, type Mark, showsPullMethod } from './standing';

const filters: { value: Filter; label: Text }[] = [
  { value: 'all', label: text('すべて', 'All') },
  ...groups.map((group) => ({ value: group, label: groupNames[group] })),
];

const sorts = Object.keys(sortNames) as Sort[];

const icons: Record<Mark, LucideIcon> = {
  answer: MessageCircleQuestion,
  document: FileText,
  pull: GitPullRequest,
  alert: CircleAlert,
  pause: CirclePause,
  moving: Clock,
  done: CircleCheck,
  closed: CircleDashed,
};

export const selectStyle =
  'h-9 min-w-0 rounded-lg border border-input bg-background px-2 text-base text-ellipsis text-foreground md:px-2.5 md:text-sm';

const conditionStyle =
  'grid min-w-0 grow basis-0 gap-0.5 text-xs whitespace-nowrap text-muted-foreground lg:flex lg:grow-0 lg:basis-auto lg:items-center lg:gap-1.5';
const tagStyle = 'inline-block rounded border px-1 text-xs whitespace-nowrap';

// 押したボタンが消えるときや、離れた操作へ案内するときに使う。画面の外なら、見える位置まで動く。
const focusOn = (id: string) => document.getElementById(id)?.focus();

type FocusProps = { onFocus: () => void; onBlur: (event: FocusEvent<HTMLElement>) => void };

/**
 * 続きの読み込みが終わると、「中断」や「読み込む」のボタンは消える。そこにあったフォーカスを、
 * 残った操作か結果へ移す。返り値は、消えるボタンを囲む要素に渡す。
 */
function useKeptFocus(): FocusProps {
  const held = useRef(false);
  useLayoutEffect(() => {
    if (!held.current || document.activeElement !== document.body) return;
    const rest = document.getElementById('older') ?? document.getElementById('older-status');
    // 一覧の先を見ていることもあるので、画面の位置は動かさない。
    rest?.focus({ preventScroll: true });
  });
  return {
    onFocus: () => {
      held.current = true;
    },
    // ほかのウィンドウへ移ったときは、同じボタンにフォーカスが残っている。
    onBlur: ({ currentTarget }) => {
      held.current = currentTarget.contains(document.activeElement);
    },
  };
}

type Props = {
  /** 読み込み済みのすべての行。絞り込みはこの中で行う。 */
  rows: TaskRow[];
  damaged: DamagedTask[];
  me: Creator | null;
  query: ListQuery;
  /** まだ読み込んでいない範囲の境目。最後まで読んだら null。 */
  until: number | null;
  older: { loading: boolean; message: string };
  concurrency: number | undefined;
  now: number;
  searchRef: Ref<HTMLInputElement>;
  onQuery: (query: ListQuery) => void;
  onOpen: (id: string) => void;
  onRefresh: () => void;
  onOlder: () => void;
  onCancelOlder: () => void;
};

export function TaskList(props: Props) {
  const { rows, damaged, me, query, until, older, concurrency, now } = props;
  const kept = useKeptFocus();
  const complete = until === null;
  // 続きがある間は、区分の件数より前に 1 回だけ示す。古い確認待ちも、ここから読み込める。
  const early = !complete || older.message !== '';
  const visible = visibleRows(rows, query, me);
  // 条件に合う依頼が 1 件もなければ、区分ごとに「ない」と並べずに 1 回だけ示す。
  const bare = visible.length === 0 && query.filter === 'all' && (isSearching(query) || query.project !== '');

  return (
    <>
      <h1 className="sr-only">{say('依頼の一覧', 'Tasks')}</h1>
      <Toolbar {...props} />
      <p role="status" className="sr-only">
        {shownNote(visible.length)}
      </p>
      {early && <Range {...props} kept={kept} />}

      {/* 絞り込みの結果にかかわらず出す。題名がないので、開ける依頼としては並べない。 */}
      {damaged.length > 0 && (
        <section id="damaged-tasks" className="mb-6 border-l-2 border-warning bg-warning-subtle px-4 py-3">
          <h2 className="text-sm">
            {say(
              `保存内容が壊れたタスク ${damaged.length} 件`,
              `Tasks with damaged saved data: ${damaged.length}`,
            )}
          </h2>
          <ul className="mt-1 grid gap-1.5">
            {damaged.map((task) => (
              <li key={task.id}>{task.damaged}</li>
            ))}
          </ul>
        </section>
      )}

      <div id="task-list">
        {bare ? (
          <Empty>{emptyNote(query, null, complete)}</Empty>
        ) : (
          groupRows(visible, query).map((section) => (
            <Group key={section.group} section={section}>
              {section.group === 'active' && concurrency !== undefined && (
                <span className="ml-auto text-xs text-muted-foreground">
                  {say(`同時に実行するのは ${concurrency} 件まで`, `Runs up to ${concurrency} at a time`)}
                </span>
              )}
              {section.group === 'closed' && (
                <span className="text-xs text-muted-foreground">{read(closedNote)}</span>
              )}
              {section.rows.length === 0 ? (
                <Empty>{emptyNote(query, section.group, complete)}</Empty>
              ) : (
                <ul
                  className={classes(
                    'basis-full divide-y border-b',
                    section.group === 'attention' ? 'border-t-2 border-t-foreground' : 'border-t',
                  )}
                >
                  {section.rows.map((row) => (
                    <li key={row.id}>
                      <Row row={row} mine={isMine(row, me)} now={now} onOpen={props.onOpen} />
                    </li>
                  ))}
                </ul>
              )}
            </Group>
          ))
        )}
        {visible.length === 0 && isSearching(query) && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => props.onQuery({ ...initialQuery, project: query.project, sort: query.sort })}
          >
            {say('絞り込みを解除', 'Clear filters')}
          </Button>
        )}
      </div>

      {!early && <Range {...props} kept={kept} />}
      {/* 読み込んだ分は上の区分にも加わる。続きは、増えた件数が見える一覧の上で読み込む。 */}
      {!complete && (
        <div
          {...kept}
          className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground"
        >
          <p>{say('まだ読み込んでいない古い依頼があります。', 'Some older tasks have not been loaded yet.')}</p>
          <Button variant="outline" size="sm" onClick={() => focusOn('older')}>
            {say('読み込む操作へ戻る', 'Back to loading options')}
          </Button>
        </div>
      )}
    </>
  );
}

/** 件数と検索が及ぶ範囲と、続きを読み込む操作。 */
function Range({ rows, damaged, until, older, kept, onOlder, onCancelOlder }: Props & { kept: FocusProps }) {
  return (
    <div
      {...kept}
      id="range"
      className="my-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground"
    >
      <p>{rangeNote(rows.length + damaged.length, until)}</p>
      {until !== null && (
        <Button
          id="older"
          variant="outline"
          size="sm"
          // 押した位置を失わないよう、読み込み中も disabled にしない。
          aria-disabled={older.loading}
          className={older.loading ? 'opacity-60' : undefined}
          onClick={onOlder}
        >
          {say('さらに古い依頼を読み込む', 'Load older tasks')}
        </Button>
      )}
      {older.loading && (
        <Button variant="ghost" size="sm" onClick={onCancelOlder}>
          {say('中断', 'Stop')}
        </Button>
      )}
      <p id="older-status" role="status" tabIndex={-1}>
        {older.loading ? say('読み込んでいます…', 'Loading…') : older.message}
      </p>
    </div>
  );
}

function Toolbar({ rows, me, query, searchRef, onQuery, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const creators = creatorOptions(rows, me);
  const note = conditionNote(query, creators);
  const reset = () => {
    onQuery({ ...query, creator: initialQuery.creator, sort: initialQuery.sort });
    focusOn('conditions');
  };
  return (
    <div role="search" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 lg:mb-6">
      <div className="flex min-w-0 basis-full items-center gap-1.5 md:grow md:basis-72 lg:max-w-80 lg:basis-58">
        <div className="relative min-w-0 grow">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            id="search"
            type="search"
            autoComplete="off"
            aria-label={say('依頼を検索', 'Search tasks')}
            aria-keyshortcuts="/"
            title={say(
              '題名、プロジェクト、作成者、Issue 番号などで探します',
              'Search by title, project, creator, Issue number, and more',
            )}
            placeholder={say('依頼を検索', 'Search tasks')}
            value={query.term}
            onChange={(event) => onQuery({ ...query, term: event.target.value })}
            className="pl-8"
          />
        </div>
        {/* 狭い画面では、変えることの少ない条件を畳み、確認待ちの行を先に見せる。 */}
        <Button
          id="conditions"
          variant="outline"
          aria-expanded={open}
          aria-controls="list-conditions"
          className="px-2.5 lg:hidden"
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontal aria-hidden="true" />
          {say('条件', 'Options')}
          <span className="sr-only">{say('（作成者と並び順）', ' (creator and sort order)')}</span>
        </Button>
        <Button
          id="refresh"
          variant="ghost"
          size="icon"
          title={say('再読み込み', 'Refresh')}
          onClick={onRefresh}
        >
          <RefreshCw aria-hidden="true" />
          <span className="sr-only">{say('再読み込み', 'Refresh')}</span>
        </Button>
      </div>
      {/* 日本語なら 320px でも 1 行に収める。長い英語や、文字を大きくしたときは、隠さずに折り返す。 */}
      <fieldset id="filters" className="flex min-w-0 basis-full flex-wrap gap-0.5 sm:gap-1 md:basis-auto">
        <legend className="sr-only">{say('状態で絞り込む', 'Filter by status')}</legend>
        {filters.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            data-filter={value}
            aria-pressed={query.filter === value}
            onClick={() => onQuery({ ...query, filter: value })}
            className={classes(
              'h-9 grow rounded-lg px-1 text-[0.8125rem] whitespace-nowrap sm:grow-0 sm:px-2.5',
              query.filter === value
                ? 'bg-accent font-semibold text-accent-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {read(label)}
          </button>
        ))}
      </fieldset>
      <div
        id="list-conditions"
        className={classes(
          'min-w-0 basis-full gap-3 sm:max-w-md lg:ml-auto lg:flex lg:max-w-none lg:basis-auto',
          open ? 'flex' : 'hidden',
        )}
      >
        {creators.length > 1 && (
          <label className={conditionStyle}>
            {say('作成者', 'Creator')}
            <select
              name="creator"
              aria-label={say('作成者で絞り込む', 'Filter by creator')}
              value={query.creator}
              onChange={(event) => onQuery({ ...query, creator: event.target.value })}
              className={`${selectStyle} lg:max-w-38`}
            >
              {creators.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={conditionStyle}>
          {say('並び順', 'Sort')}
          <select
            name="sort"
            aria-label={say('並び順', 'Sort order')}
            value={query.sort}
            onChange={(event) => {
              const sort = sorts.find((value) => value === event.target.value);
              if (sort) onQuery({ ...query, sort });
            }}
            className={selectStyle}
          >
            {sorts.map((value) => (
              <option key={value} value={value}>
                {read(sortNames[value])}
              </option>
            ))}
          </select>
        </label>
      </div>
      {/* 広い画面では、選んだ値が選択欄に見えている。 */}
      {note && (
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-2 text-[0.8125rem] lg:hidden">
          <p className="min-w-0">{say(`${note}で表示中`, note)}</p>
          <Button variant="link" size="sm" onClick={reset}>
            {say('条件を解除', 'Reset options')}
          </Button>
        </div>
      )}
    </div>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="basis-full border-y py-4 text-muted-foreground">{children}</p>;
}

type GroupProps = { section: RowGroup; children: ReactNode };

function Group({ section: { group, rows }, children }: GroupProps) {
  const id = useId();
  const main = group === 'attention';
  return (
    <section
      aria-labelledby={id}
      data-group={group}
      className="mb-7 flex flex-wrap items-baseline gap-x-2.5 gap-y-2"
    >
      <h2 id={id} className={main ? 'text-xl' : 'text-sm'}>
        {read(groupNames[group])}
      </h2>
      <p
        className={classes(
          'tabular-nums',
          main ? 'text-xl font-semibold text-primary' : 'text-sm text-muted-foreground',
        )}
      >
        {rows.length}
        <span className="sr-only">{say(' 件', rows.length === 1 ? ' task' : ' tasks')}</span>
      </p>
      {children}
    </section>
  );
}

type RowProps = { row: TaskRow; mine: boolean; now: number; onOpen: (id: string) => void };

function Row({ row, mine, now, onOpen }: RowProps) {
  const { status, next, mark } = guideOf(row);
  const Icon = icons[mark];
  const waiting = groupOf(row) === 'attention';
  const tone = !waiting ? 'text-muted-foreground' : mark === 'alert' ? 'text-warning' : 'text-primary';
  // 新しいタブで開く操作は、ブラウザーに任せる。
  const open = (event: MouseEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(row.id);
  };
  return (
    <a
      href={searchOf({ name: 'task', id: row.id })}
      data-task={row.id}
      onClick={open}
      className="task-row -mx-2 grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-sm px-2 py-2.5 text-foreground hover:bg-muted focus-visible:-outline-offset-2 lg:min-h-17 lg:grid-cols-[1.25rem_minmax(0,1fr)_13rem_12rem] lg:items-center lg:gap-x-4 lg:py-2"
    >
      <Icon aria-hidden="true" className={classes('mt-0.5 size-5 lg:mt-0', tone)} />
      <span className="min-w-0">
        <span className="block text-[0.9375rem] leading-normal font-semibold">{row.title}</span>
        {row.targets && (
          <span className="block text-xs wrap-anywhere text-muted-foreground">{row.targets.join(' · ')}</span>
        )}
        <span className="row-status block text-muted-foreground">
          {status}
          {showsPullMethod(row) && (
            <span
              title={say(
                '差分の承認は、自動で作成する GitHub の PR で行います',
                'Changes are approved in a GitHub PR that Sacty creates automatically',
              )}
              className={`ml-2 ${tagStyle}`}
            >
              {say('PR 方式', 'Via PR')}
            </span>
          )}
        </span>
      </span>
      <span
        className={classes(
          'row-next col-start-2 flex items-center gap-1 lg:col-start-4 lg:row-start-1 lg:justify-between',
          tone,
          waiting && 'font-semibold',
        )}
      >
        {next}
        <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
      </span>
      <span className="col-start-2 flex min-w-0 flex-wrap gap-x-3 text-[0.8125rem] text-muted-foreground lg:col-start-3 lg:row-start-1">
        <span className="lg:basis-full">
          <span className="sr-only">{say('プロジェクト　', 'Project ')}</span>
          {row.project}
          {row.issue > 0 && ` #${row.issue}`}
        </span>
        {row.created_by ? (
          <span title={creatorTitle(row.created_by)}>
            {say('作成', 'Created by')} {shownName(row.created_by)}
            {mine && say('（自分）', ' (me)')}
          </span>
        ) : (
          // 名前のある行に紛れないよう、枠で囲む。
          <span className={`${tagStyle} border-dashed border-input`}>
            {say('作成者の記録なし', 'Creator not recorded')}
          </span>
        )}
        <time dateTime={new Date(row.updated).toISOString()} title={fullStamp(row.updated)}>
          {say('更新', 'Updated')} {relativeTime(row.updated, now)}
        </time>
      </span>
    </a>
  );
}
