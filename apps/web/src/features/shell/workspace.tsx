import { ArrowLeft, ArrowRight, Keyboard, Plus, UserRound } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { Button } from '@/components/ui/button';
import { TaskActions } from '@/features/actions';
import { ProjectContexts } from '@/features/contexts';
import { NewTask } from '@/features/create';
import { TaskDetail } from '@/features/detail';
import type { Navigation } from '@/features/detail/parts';
import { createApi, createLoginApi } from '@/lib/api';
import { say, type Text } from '@/lib/locale';
import { shownName } from '@/lib/people';
import type { TaskRow } from '@/lib/types';
import { AccountDialog, HelpDialog } from './dialogs';
import {
  attentionOrder,
  classes,
  initialQuery,
  nextAttention,
  pageTitle,
  projectOptions,
  settleQuery,
  stamp,
  visibleRows,
} from './model';
import { homeRoute, useRoute, type Route } from './route';
import { guardApi, type Access, type Denied } from './session';
import { createConsoleStore, type ConsoleStore } from './store';
import { selectStyle, TaskList } from './task-list';
import { Toast, useToast } from './toast';
import { TopBar } from './top-bar';

const pollInterval = 2200;
const noRefs: string[] = [];
const noRows: TaskRow[] = [];

type Props = {
  access: Access;
  /** 接続を終える理由。閉じた後の画面に残るので、対訳のまま渡す。 */
  onDenied: (reason: Text | string) => void;
  onIdentityChange: () => void;
  onSwitch: (token: string) => void;
  onLogout: () => void;
};

// 接続ごとに key を変えて作り直す部品。取得した内容と絞り込みは、すべてこの中にだけ置く。
export function Workspace({ access, onDenied, onIdentityChange, onSwitch, onLogout }: Props) {
  const { message, notify } = useToast();
  const { route, open, home, back } = useRoute();
  const taskId = route.name === 'task' ? route.id : null;
  const login = access.kind === 'login' ? access.user : null;
  const [denied] = useState((): Denied => (_message, reason) => onDenied(reason));
  const [api] = useState(() =>
    guardApi(access.kind === 'login' ? createLoginApi(access.user) : createApi(access.token), denied),
  );
  const [store] = useState(() =>
    createConsoleStore({ api, login, initial: taskId, onDenied: denied, onIdentityChange }),
  );
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [chosen, setQuery] = useState(initialQuery);
  const [dialog, setDialog] = useState<'help' | 'account' | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  // 本文の外にある承認の画面から、本文のタブと記録を開く。
  const navigation = useRef<Navigation>(null);
  const now = useClock();
  usePolling(store);
  useEffect(() => {
    if (store.getState().selected !== taskId) void store.select(taskId);
  }, [store, taskId]);
  const scroll = usePaneMoves(route, paneRef);
  useSearchKey(searchRef);

  const { catalog, loaded, me, rows } = state;
  const query = settleQuery(chosen, rows, me);
  // 画面を移った直後は、まだ前の依頼の内容が残っている。
  const current = state.selected === taskId;
  const detail = current ? state.detail : null;
  const error = current ? state.detailError : '';
  const composing = route.name === 'home' && state.composing;
  // 依頼を書いている間は、対象をフォームだけで選ぶ。一覧の絞り込みと「新しい依頼」は出さない。
  const writing = route.name === 'new' || composing;
  const listed = rows.length + state.damaged.length > 0;
  const heading = detail?.task.input.title ?? rows.find((row) => row.id === taskId)?.title;
  const next = useNextAttention(taskId ? visibleRows(rows, { ...query, filter: 'all' }, me) : noRows, taskId);

  // 言語を切り替えると文が変わるので、開いたままの画面の題名も付け直す。
  const title = pageTitle(route.name === 'new' ? say('依頼の作成', 'New task') : heading);
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = pageTitle();
    };
  }, [title]);

  const refresh = useCallback(() => void store.sync(true), [store]);
  const select = useCallback((id: string) => open({ name: 'task', id }), [open]);
  const create = useCallback(
    (refs: string[] = noRefs, mode?: 'plan', follow?: import('../create/unfinished').FollowUp) =>
      open({ name: 'new', refs, ...(mode && { mode }), ...(follow && { follow }) }),
    [open],
  );
  // 登録できた依頼に置き換え、「戻る」で空の作成画面に戻さない。
  const replacing = route.name === 'new';
  const created = useCallback(
    (id: string) => {
      open({ name: 'task', id }, replacing);
      refresh();
    },
    [open, refresh, replacing],
  );
  // 最初の依頼欄を閉じる。ほかの依頼が届いていれば、一覧に替わる。
  const closeFirst = () => {
    if (!state.composing) return;
    void store.select(null);
    // アドレスは変わらないので、本文の先頭と、消えるボタンのフォーカスをここで合わせる。
    scroll.reset();
    paneRef.current?.focus({ preventScroll: true });
  };
  const goHome = () => {
    closeFirst();
    home();
  };
  const cancel = () => {
    closeFirst();
    if (route.name === 'new') back();
  };
  const switchProject = (project: string) => {
    setQuery({ ...query, project });
    scroll.reset();
    if (route.name !== 'home') open(homeRoute);
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <TopBar
        connection={state.connection}
        onHome={goHome}
        work={
          catalog &&
          !writing && (
            <>
              <select
                id="project-switch"
                aria-label={say('表示するプロジェクト', 'Project to show')}
                value={query.project}
                onChange={(event) => switchProject(event.target.value)}
                className={`${selectStyle} grow md:max-w-56 lg:max-w-72`}
              >
                <option value="">{say('全プロジェクト', 'All projects')}</option>
                {projectOptions(catalog, rows, query.project).map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {/* 詳細では、その依頼の操作を優先して目立たせない。 */}
              <Button
                id="new"
                variant={taskId ? 'outline' : 'default'}
                className="max-sm:px-2.5"
                onClick={() => create()}
              >
                <Plus aria-hidden="true" />
                {say('新しい依頼', 'New task')}
              </Button>
            </>
          )
        }
      >
        {catalog && (
          <ProjectContexts
            onOpenTask={select}
            api={api}
            catalog={catalog}
            notify={notify}
            refresh={refresh}
            initialProject={query.project || undefined}
          />
        )}
        <Button id="help" variant="ghost" size="sm" onClick={() => setDialog('help')}>
          <Keyboard aria-hidden="true" />
          <span className="max-lg:sr-only">{say('操作ヒント', 'Help')}</span>
        </Button>
        <Button
          id="account"
          variant="ghost"
          size="sm"
          title={
            login
              ? say('ログイン中の利用者', 'Signed-in user')
              : say('接続の切り替えとログアウト', 'Switch connection or sign out')
          }
          onClick={() => setDialog('account')}
        >
          <UserRound aria-hidden="true" />
          <span className="max-w-40 truncate max-lg:sr-only">
            {me ? shownName(me) : say('接続', 'Connection')}
          </span>
        </Button>
      </TopBar>

      {state.connection === 'offline' && loaded && (
        <div
          id="notice"
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b bg-warning-subtle px-4 py-2 sm:px-6"
        >
          <p>
            {state.notice}
            {state.lastSeen &&
              say(
                ` ${stamp(state.lastSeen)} 時点の内容を表示しています。`,
                ` Showing what was loaded on ${stamp(state.lastSeen)}.`,
              )}
          </p>
          <Button variant="outline" size="sm" onClick={refresh}>
            {say('今すぐ再接続', 'Reconnect now')}
          </Button>
        </div>
      )}

      {/* 操作は本文の外に置く。本文がどれだけ長くても、下部の操作は隠れない。 */}
      <main id="main" className="flex min-h-0 flex-1 flex-col">
        {/* relative は、本文の sr-only（absolute）をこの中に収める。外すと、ページ全体が延びてスクロールする。 */}
        <div
          ref={paneRef}
          id="pane"
          tabIndex={-1}
          onScroll={scroll.remember}
          className="relative min-h-0 flex-1 overflow-y-auto"
        >
          <div className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6 sm:py-5">
            {/* 依頼が 1 件もなければ、戻っても同じ依頼欄しかない。 */}
            {(taskId || (writing && listed)) && (
              <div
                className={classes(
                  'mb-3 flex flex-wrap items-center justify-between gap-2',
                  writing && 'mx-auto max-w-3xl',
                )}
              >
                <Button variant="ghost" size="sm" className="back-link -ml-2" onClick={goHome}>
                  <ArrowLeft aria-hidden="true" />
                  {say('依頼の一覧', 'Tasks')}
                </Button>
                {next && (
                  <Button
                    id="next-attention"
                    variant="ghost"
                    size="sm"
                    title={next.title}
                    className="-mr-2"
                    onClick={() => select(next.id)}
                  >
                    {say('次の確認へ', 'Next to check')}
                    <ArrowRight aria-hidden="true" />
                  </Button>
                )}
              </div>
            )}
            {detail && error && (
              <p role="status" className="mb-4 border-l-2 border-warning pl-3">
                {say('最新の内容を読み込めませんでした。', 'Could not load the latest version. ')}
                {error}
              </p>
            )}
            {!catalog || (!loaded && !detail) || (taskId && !detail) ? (
              <Placeholder heading={heading} error={error || (loaded ? '' : state.notice)} onRetry={refresh} />
            ) : detail ? (
              <TaskDetail
                key={detail.task.id}
                handle={navigation}
                api={api}
                detail={detail}
                catalog={catalog}
                notify={notify}
                refresh={refresh}
                select={select}
                onNew={create}
              />
            ) : route.name === 'new' || composing ? (
              <NewTask
                api={api}
                catalog={catalog}
                initialRefs={route.name === 'new' ? route.refs : noRefs}
                initialProject={query.project || undefined}
                initialMode={route.name === 'new' ? route.mode : undefined}
                follow={route.name === 'new' ? route.follow : undefined}
                onCreated={created}
                // 依頼が 1 件もない一覧で出したときは、戻る先がない。
                onCancel={route.name === 'new' || rows.length ? cancel : undefined}
                notify={notify}
                refresh={store.reread}
              />
            ) : (
              <TaskList
                rows={rows}
                damaged={state.damaged}
                me={me}
                query={query}
                until={state.until}
                older={state.older}
                concurrency={catalog.concurrency}
                now={now}
                searchRef={searchRef}
                onQuery={setQuery}
                onOpen={select}
                onRefresh={refresh}
                onOlder={() => void store.loadOlder()}
                onCancelOlder={store.cancelOlder}
              />
            )}
          </div>
        </div>
        {detail && catalog && (
          <div id="footer" className="max-h-[45dvh] shrink-0 overflow-y-auto">
            <TaskActions
              key={detail.task.id}
              navigation={navigation}
              api={api}
              detail={detail}
              catalog={catalog}
              notify={notify}
              refresh={refresh}
              select={select}
              onNew={create}
            />
          </div>
        )}
      </main>

      <HelpDialog open={dialog === 'help'} onClose={() => setDialog(null)} />
      <AccountDialog
        open={dialog === 'account'}
        login={Boolean(login)}
        me={me}
        onClose={() => setDialog(null)}
        onSwitch={(token) => {
          setDialog(null);
          onSwitch(token);
        }}
        onLogout={onLogout}
      />
      <Toast message={message} />
    </div>
  );
}

type PlaceholderProps = { heading?: string; error: string; onRetry: () => void };

function Placeholder({ heading, error, onRetry }: PlaceholderProps) {
  if (error) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 py-6">
        <h1 className="text-lg">{heading ?? say('読み込めませんでした', 'Could not load')}</h1>
        <p>{error}</p>
        <Button variant="outline" onClick={onRetry}>
          {say('もう一度読み込む', 'Load again')}
        </Button>
      </div>
    );
  }
  return (
    <div className="py-6">
      {heading && <h1 className="mb-2 text-lg">{heading}</h1>}
      <p role="status" className="text-muted-foreground">
        {say('読み込んでいます…', 'Loading…')}
      </p>
    </div>
  );
}

/** 次に確認する依頼。rows は、一覧と同じ条件と並び順の行。 */
function useNextAttention(rows: TaskRow[], taskId: string | null): TaskRow | null {
  const [kept, setOrder] = useState<string[]>([]);
  const order = attentionOrder(kept, rows, taskId);
  // 一覧に戻ったときと、並びにない確認待ちを開いたときだけ変わる。
  if (order !== kept) setOrder(order);
  return taskId ? nextAttention(rows, taskId, order) : null;
}

/** 画面を移ったら先頭とフォーカスを合わせ、一覧に戻ったら元の位置と、最後に開いた依頼に戻す。 */
function usePaneMoves(route: Route, paneRef: RefObject<HTMLDivElement | null>) {
  const screen = JSON.stringify(route);
  const last = useRef({ screen, top: 0, task: route.name === 'task' ? route.id : '' });

  useLayoutEffect(() => {
    const pane = paneRef.current;
    const memory = last.current;
    if (!pane || memory.screen === screen) return;
    memory.screen = screen;
    // 上部の切り替えを操作している間は、キーボードの位置を動かさない。
    const switching = document.activeElement instanceof HTMLSelectElement;
    if (route.name !== 'home') {
      if (route.name === 'task') memory.task = route.id;
      pane.scrollTo(0, 0);
      if (!switching) pane.focus({ preventScroll: true });
      return;
    }
    pane.scrollTo(0, memory.top);
    if (switching) return;
    const row = [...pane.querySelectorAll<HTMLElement>('[data-task]')].find(
      ({ dataset }) => dataset.task === memory.task,
    );
    row?.scrollIntoView({ block: 'nearest' });
    (row ?? pane).focus({ preventScroll: true });
  }, [paneRef, route, screen]);

  return {
    remember: () => {
      if (route.name === 'home') last.current.top = paneRef.current?.scrollTop ?? 0;
    },
    /** 一覧の中身が替わったので、前の位置には戻さない。 */
    reset: () => {
      last.current.top = 0;
      if (route.name === 'home') paneRef.current?.scrollTo(0, 0);
    },
  };
}

function useSearchKey(searchRef: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      if (document.querySelector('[role="dialog"]') || !searchRef.current) return;
      event.preventDefault();
      searchRef.current.focus();
    };
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, [searchRef]);
}

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function usePolling(store: ConsoleStore): void {
  useEffect(() => {
    const poll = () => {
      if (!document.hidden) void store.sync();
    };
    const resume = () => {
      if (!document.hidden) void store.sync(true);
    };
    store.start();
    void store.sync(true);
    const timer = window.setInterval(poll, pollInterval);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      store.stop();
    };
  }, [store]);
}
