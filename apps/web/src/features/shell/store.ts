import { loginCreator, type Api } from '@/lib/api';
import { splitTasks } from '@/lib/tasks';
import type { Catalog, Creator, DamagedTask, Detail, TaskRow } from '@/lib/types';
import { creatorKey, referencesChanged, sortRows } from './model';
import { messageOf, statusOf } from './session';

export type Connection = 'connecting' | 'online' | 'offline';

export type ConsoleState = {
  catalog: Catalog | null;
  me: Creator | null;
  rows: TaskRow[];
  damaged: DamagedTask[];
  loaded: boolean;
  selected: string | null;
  detail: Detail | null;
  detailError: string;
  // 依頼がない画面で書き始めた内容を、他の人の依頼が届いても残す。
  composing: boolean;
  connection: Connection;
  notice: string;
  lastSeen: number | null;
};

export type StoreOptions = {
  api: Api;
  /** この接続でログインしている利用者。トークンの接続では null。 */
  login: Creator | null;
  initial: string | null;
  wide: () => boolean;
  notify: (message: string) => void;
  onDenied: (message: string) => void;
  onIdentityChange: () => void;
};

export type ConsoleStore = {
  getState: () => ConsoleState;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  stop: () => void;
  sync: (force?: boolean) => Promise<void>;
  select: (id: string | null) => Promise<void>;
};

const empty: ConsoleState = {
  catalog: null,
  me: null,
  rows: [],
  damaged: [],
  loaded: false,
  selected: null,
  detail: null,
  detailError: '',
  composing: false,
  connection: 'connecting',
  notice: '',
  lastSeen: null,
};

// 内容が同じなら前の参照を返し、定期取得のたびに画面を描き直さない。
function keep<T>(before: T, after: T): T {
  return JSON.stringify(before) === JSON.stringify(after) ? before : after;
}

export function createConsoleStore(options: StoreOptions): ConsoleStore {
  const { api, login } = options;
  const listeners = new Set<() => void>();
  let state: ConsoleState = { ...empty, me: login, selected: options.initial };
  let life: AbortController | null = null;
  let request: AbortController | null = null;
  let loading: string | null = null;
  let running: Promise<void> | null = null;
  let forced = false;
  let pickFirst = true;
  let lastSeen: number | null = null;

  function patch(next: Partial<ConsoleState>): void {
    const keys = Object.keys(next) as (keyof ConsoleState)[];
    if (keys.every((key) => Object.is(state[key], next[key]))) return;
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function dropRequest(): void {
    request?.abort();
    request = null;
    loading = null;
  }

  function erase(): void {
    dropRequest();
    patch(empty);
  }

  async function identity(signal: AbortSignal): Promise<Creator | null> {
    // ログインの Cookie はほかのタブで替わることがある。確認できなければ、取得した内容も使わない。
    if (login) return loginCreator(await api.get<unknown>('/api/me', { signal }));
    // トークンの接続では利用者の表示は補助なので、取得できなくても一覧は使えるようにする。
    try {
      const me = await api.get<Creator | null>('/api/me', { signal });
      return typeof me?.name === 'string' ? me : state.me;
    } catch (error) {
      if ([401, 403].includes(statusOf(error) ?? 0)) throw error;
      return state.me;
    }
  }

  async function loadDetail(id: string): Promise<void> {
    dropRequest();
    const current = new AbortController();
    request = current;
    loading = id;
    const stale = () => request !== current || state.selected !== id;
    try {
      const detail = await api.get<Detail>(`/api/tasks/${encodeURIComponent(id)}`, {
        signal: current.signal,
      });
      if (stale()) return;
      const shown = state.detail;
      const older = shown?.task.id === detail.task.id && detail.task.revision < shown.task.revision;
      patch({
        detail: older ? shown : keep(shown, detail),
        selected: detail.task.id,
        detailError: '',
      });
    } catch (error) {
      if (stale()) return;
      const status = statusOf(error);
      if (status === 401) {
        erase();
        options.onDenied(messageOf(error));
      } else if (status === 403 || status === 404) {
        // URL の依頼が開けないときだけ、代わりに一覧の先頭を選び直す。
        pickFirst = !state.rows.some((row) => row.id === id);
        patch({ selected: null, detail: null, detailError: '' });
        options.notify(messageOf(error));
      } else {
        patch({ detailError: messageOf(error) });
      }
    } finally {
      if (request === current) {
        request = null;
        loading = null;
      }
    }
  }

  async function pass(force: boolean): Promise<void> {
    const signal = life?.signal;
    if (!signal) return;
    try {
      const full = force || !state.catalog || state.connection === 'offline';
      const [catalog, me, list] = await Promise.all([
        full ? api.get<Catalog>('/api/catalog', { signal }) : state.catalog,
        full || login ? identity(signal) : state.me,
        api.get<(TaskRow | DamagedTask)[] | null>('/api/tasks', { signal }),
      ]);
      if (signal.aborted) return;
      const known = login ?? state.me;
      if (known && me && creatorKey(known) !== creatorKey(me)) {
        erase();
        options.onIdentityChange();
        return;
      }
      const before = state.rows;
      const received = splitTasks(list ?? []);
      const rows = keep(before, received.rows);
      const damaged = keep(state.damaged, received.damaged);
      let selected = state.selected;
      if (!selected && pickFirst && options.wide()) {
        selected = sortRows(rows, 'priority')[0]?.id ?? null;
      }
      pickFirst = false;
      lastSeen = Date.now();
      patch({
        catalog: keep(state.catalog, catalog),
        me: keep(state.me, me),
        rows,
        damaged,
        loaded: true,
        selected,
        composing: !selected && (state.composing || rows.length + damaged.length === 0),
        connection: 'online',
        notice: '',
      });
      if (!selected || (loading === selected && !force)) return;
      const detail = state.detail;
      const row = rows.find((item) => item.id === selected);
      if (
        force ||
        state.detailError ||
        !detail ||
        detail.task.id !== selected ||
        (row && row.revision !== detail.task.revision) ||
        referencesChanged(detail, before, rows)
      ) {
        await loadDetail(selected);
      }
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403].includes(statusOf(error) ?? 0)) {
        erase();
        options.onDenied(messageOf(error));
        return;
      }
      patch({ connection: 'offline', notice: messageOf(error), lastSeen });
    }
  }

  async function drain(): Promise<void> {
    try {
      do {
        const force = forced;
        forced = false;
        await pass(force);
      } while (forced);
    } finally {
      running = null;
    }
  }

  // 取得中の更新依頼は捨てず、終わり次第もう一度取る。操作の直後に古い結果で止まらない。
  function sync(force = false): Promise<void> {
    if (!life) return Promise.resolve();
    if (force) forced = true;
    running ??= drain();
    return running;
  }

  async function select(id: string | null): Promise<void> {
    if (!life) return;
    if (id !== state.selected || !state.detail) {
      dropRequest();
      patch({ selected: id, detail: null, detailError: '', composing: false });
    }
    if (id) await loadDetail(id);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      life ??= new AbortController();
    },
    stop() {
      life?.abort();
      life = null;
      forced = false;
      dropRequest();
    },
    sync,
    select,
  };
}
