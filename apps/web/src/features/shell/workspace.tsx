import { ArrowLeft, Keyboard, Plus, UserRound } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { TaskActions } from '@/features/actions';
import { ProjectContexts } from '@/features/contexts';
import { NewTask } from '@/features/create';
import { TaskDetail } from '@/features/detail';
import type { Navigation } from '@/features/detail/parts';
import { createApi, createLoginApi } from '@/lib/api';
import { AccountDialog, HelpDialog } from './dialogs';
import { classes, initialQuery, stamp } from './model';
import { guardApi, showTaskInAddress, taskFromSearch, type Access } from './session';
import { createConsoleStore, type ConsoleStore } from './store';
import { TaskList } from './task-list';
import { Toast, useToast } from './toast';
import { TopBar } from './top-bar';

const baseTitle = 'Sacty v2 · ソフトウェアファクトリー';
const pollInterval = 2200;
const noRefs: string[] = [];

type Panel = { kind: 'new'; refs: string[] } | { kind: 'help' } | { kind: 'account' };

type Props = {
  access: Access;
  onDenied: (message: string) => void;
  onIdentityChange: () => void;
  onSwitch: (token: string) => void;
  onLogout: () => void;
};

// 接続ごとに key を変えて作り直す部品。取得した内容はすべてこの中にだけ置く。
export function Workspace({ access, onDenied, onIdentityChange, onSwitch, onLogout }: Props) {
  const { message, notify } = useToast();
  const login = access.kind === 'login' ? access.user : null;
  const [api] = useState(() =>
    guardApi(access.kind === 'login' ? createLoginApi(access.user) : createApi(access.token), onDenied),
  );
  const [store] = useState(() =>
    createConsoleStore({
      api,
      login,
      initial: taskFromSearch(window.location.search),
      wide: () => window.matchMedia('(min-width: 48rem)').matches,
      notify,
      onDenied,
      onIdentityChange,
    }),
  );
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [query, setQuery] = useState(initialQuery);
  const [panel, setPanel] = useState<Panel | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  // 本文の外にある承認の画面から、本文のタブと記録を開く。
  const navigation = useRef<Navigation>(null);
  const now = useClock();
  usePolling(store);

  const { catalog, detail, selected, composing, loaded, rows } = state;
  const detailId = detail?.task.id;
  const title = detail?.task.input.title;
  const inlineForm = !selected && composing;

  const refresh = useCallback(() => void store.sync(true), [store]);
  const select = useCallback(
    (id: string) => {
      moveFocus.current = true;
      void store.select(id);
    },
    [store],
  );
  const create = useCallback(
    (refs?: string[]) => {
      if (inlineForm) paneRef.current?.querySelector<HTMLElement>('input, textarea, select')?.focus();
      else setPanel({ kind: 'new', refs: refs ?? noRefs });
    },
    [inlineForm],
  );
  const created = useCallback(
    (id: string) => {
      setPanel(null);
      setQuery(initialQuery);
      select(id);
      refresh();
    },
    [select, refresh],
  );
  const backToList = () => {
    void store.select(null);
    window.requestAnimationFrame(() => document.getElementById('task-list')?.focus());
  };

  useEffect(() => showTaskInAddress(selected), [selected]);

  useEffect(() => {
    document.title = title ? `${title} · Sacty v2` : baseTitle;
    return () => {
      document.title = baseTitle;
    };
  }, [title]);

  useEffect(() => {
    if (!detailId) return;
    paneRef.current?.scrollTo(0, 0);
    if (moveFocus.current) paneRef.current?.focus({ preventScroll: true });
    moveFocus.current = false;
  }, [detailId]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return;
      if (document.querySelector('[role="dialog"]') || !searchRef.current?.offsetParent) return;
      event.preventDefault();
      searchRef.current.focus();
    };
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);

  // 狭い画面では、一覧と作業領域のどちらか一方だけを出す。
  const showPane = Boolean(selected) || composing || !loaded;
  const closePanel = () => setPanel(null);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <TopBar connection={state.connection}>
        {catalog && <ProjectContexts api={api} catalog={catalog} notify={notify} refresh={refresh} />}
        <Button id="help" variant="ghost" size="sm" onClick={() => setPanel({ kind: 'help' })}>
          <Keyboard aria-hidden="true" />
          <span className="max-lg:sr-only">操作ヒント</span>
        </Button>
        <Button
          id="account"
          variant="ghost"
          size="sm"
          title={login ? 'ログイン中の利用者' : '接続の切り替えとログアウト'}
          onClick={() => setPanel({ kind: 'account' })}
        >
          <UserRound aria-hidden="true" />
          <span className="max-w-40 truncate max-lg:sr-only">{state.me?.name ?? '接続'}</span>
        </Button>
        <Button id="new" disabled={!catalog} onClick={() => create()}>
          <Plus aria-hidden="true" />
          <span className="max-sm:sr-only">新しい依頼</span>
        </Button>
      </TopBar>

      {state.connection === 'offline' && loaded && (
        <div
          id="notice"
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b bg-amber-50 px-4 py-2 sm:px-5"
        >
          <p>
            {state.notice}
            {state.lastSeen && ` ${stamp(state.lastSeen)} 時点の内容を表示しています。`}
          </p>
          <Button variant="outline" size="sm" onClick={refresh}>
            今すぐ再接続
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside
          id="sidebar"
          aria-label="依頼の一覧"
          className={classes(
            'min-h-0 w-full flex-col md:flex md:w-72 md:shrink-0 md:border-r lg:w-84',
            showPane ? 'hidden' : 'flex',
          )}
        >
          <TaskList
            rows={rows}
            damaged={state.damaged}
            me={state.me}
            loaded={loaded}
            selected={selected}
            concurrency={catalog?.concurrency}
            query={query}
            now={now}
            searchRef={searchRef}
            onQuery={setQuery}
            onSelect={select}
            onRefresh={refresh}
          />
        </aside>

        {/* 操作は本文の外に置く。本文がどれだけ長くても、下部の操作は隠れない。 */}
        <main
          id="main"
          className={classes('min-h-0 min-w-0 flex-1 flex-col md:flex', showPane ? 'flex' : 'hidden')}
        >
          {/* relative は、本文の sr-only（absolute）をこの中に収める。外すと、ページ全体が延びてスクロールする。 */}
          <div ref={paneRef} id="pane" tabIndex={-1} className="relative min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-5xl px-4 py-5 sm:px-6 lg:px-8">
              {rows.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="back-link mb-3 -ml-2 md:hidden"
                  onClick={backToList}
                >
                  <ArrowLeft aria-hidden="true" />
                  依頼の一覧
                </Button>
              )}
              {detail && state.detailError && (
                <p role="status" className="mb-4 border-l-2 border-amber-500 pl-3">
                  最新の内容を読み込めませんでした。{state.detailError}
                </p>
              )}
              {detail && catalog ? (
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
              ) : inlineForm && catalog ? (
                <section className="mx-auto max-w-3xl sm:py-6">
                  <h1 className="text-xl">{rows.length ? '依頼を作成' : '最初の依頼を作成'}</h1>
                  <p className="mt-1 mb-6 text-muted-foreground">
                    調べたいことや実現したいことを書いてください。調査や企画はここで受け取れます。開発は提案から始められます。
                  </p>
                  <NewTask
                    api={api}
                    catalog={catalog}
                    initialRefs={noRefs}
                    onCreated={created}
                    onCancel={rows.length ? backToList : undefined}
                    notify={notify}
                    refresh={refresh}
                  />
                </section>
              ) : (
                <Placeholder
                  heading={rows.find((row) => row.id === selected)?.title}
                  error={state.detailError || (loaded ? '' : state.notice)}
                  loading={!loaded || Boolean(selected)}
                  onRetry={refresh}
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
      </div>

      {/* 書きかけの依頼を、外側の押し間違いで失わないようにする。 */}
      <Dialog
        open={panel?.kind === 'new'}
        disablePointerDismissal
        onOpenChange={(open) => !open && closePanel()}
      >
        {/* 見出しはフォームが持つ。右上の閉じるボタンと重ならないだけの余白を上に取る。 */}
        <DialogContent className="pt-11 sm:max-w-3xl">
          {panel?.kind === 'new' && catalog && (
            <>
              <DialogTitle className="sr-only">
                {panel.refs.length ? 'この成果から依頼' : '新しい依頼'}
              </DialogTitle>
              <NewTask
                api={api}
                catalog={catalog}
                initialRefs={panel.refs}
                onCreated={created}
                onCancel={closePanel}
                notify={notify}
                refresh={refresh}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
      <HelpDialog open={panel?.kind === 'help'} onClose={closePanel} />
      <AccountDialog
        open={panel?.kind === 'account'}
        login={Boolean(login)}
        me={state.me}
        onClose={closePanel}
        onSwitch={(next) => {
          closePanel();
          onSwitch(next);
        }}
        onLogout={onLogout}
      />
      <Toast message={message} />
    </div>
  );
}

type PlaceholderProps = { heading?: string; error: string; loading: boolean; onRetry: () => void };

function Placeholder({ heading, error, loading, onRetry }: PlaceholderProps) {
  if (error) {
    return (
      <div role="alert" className="grid justify-items-start gap-3 py-6">
        <h1 className="text-lg">{heading ?? '読み込めませんでした'}</h1>
        <p>{error}</p>
        <Button variant="outline" onClick={onRetry}>
          もう一度読み込む
        </Button>
      </div>
    );
  }
  return (
    <div className="py-6">
      {heading && <h1 className="mb-2 text-lg">{heading}</h1>}
      <p role="status" className="text-muted-foreground">
        {loading ? '依頼を読み込んでいます…' : '一覧から依頼を選んでください。'}
      </p>
    </div>
  );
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
