import { loginCreator, type Api } from '@/lib/api';
import { locale, read, text, type Text } from '@/lib/locale';
import { olderPath, splitTasks, withLatest, withOlder, type TaskEntry, type TaskRange } from '@/lib/tasks';
import type { Catalog, Creator, DamagedTask, Detail, OlderTasks, TaskRow } from '@/lib/types';
import { creatorKey, referencesChanged } from './model';
import { reasonOf, statusOf, tellDenied, type Denied } from './session';

export type Connection = 'connecting' | 'online' | 'offline';

export type ConsoleState = {
  catalog: Catalog | null;
  me: Creator | null;
  rows: TaskRow[];
  damaged: DamagedTask[];
  /** この時刻より前に更新された依頼は、まだ読み込んでいない。最後まで読んだら null。 */
  until: number | null;
  older: { loading: boolean; message: string };
  loaded: boolean;
  selected: string | null;
  detail: Detail | null;
  detailError: string;
  /** 開いた依頼がないか、見られない。定期取得では読み直さない。 */
  detailGone: boolean;
  /** 依頼が 1 件もない一覧で出す、最初の依頼欄。書き始めた内容を、他の人の依頼が届いても残す。 */
  composing: boolean;
  connection: Connection;
  notice: string;
  lastSeen: number | null;
};

/** 中で持つ状態。文は対訳のまま持ち、読むときに今の言語にする。言語を切り替えても取得し直さない。 */
type Held = Omit<ConsoleState, 'older' | 'detailError' | 'notice'> & {
  older: { loading: boolean; message: Text | string };
  detailError: Text | string;
  notice: Text | string;
};

const present = (held: Held): ConsoleState => ({
  ...held,
  older: { ...held.older, message: read(held.older.message) },
  detailError: read(held.detailError),
  notice: read(held.notice),
});

export type StoreOptions = {
  api: Api;
  /** この接続でログインしている利用者。トークンの接続では null。 */
  login: Creator | null;
  initial: string | null;
  onDenied: Denied;
  onIdentityChange: () => void;
};

export type ConsoleStore = {
  /** 状態も言語も変わらなければ、同じ参照を返す。 */
  getState: () => ConsoleState;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  stop: () => void;
  sync: (force?: boolean) => Promise<void>;
  /** 設定と一覧をすぐに読み直し、今の内容を読めたかを返す。 */
  reread: () => Promise<boolean>;
  select: (id: string | null) => Promise<void>;
  /** 読み込んだ範囲の続きを 1 回分だけ読む。人が求めたときだけ呼ぶ。 */
  loadOlder: () => Promise<void>;
  cancelOlder: () => void;
};

const idle = { loading: false, message: '' };

const empty: Held = {
  catalog: null,
  me: null,
  rows: [],
  damaged: [],
  until: null,
  older: idle,
  loaded: false,
  selected: null,
  detail: null,
  detailError: '',
  detailGone: false,
  composing: false,
  connection: 'connecting',
  notice: '',
  lastSeen: null,
};

/** 応答がないまま、内容が古いと示すまでの時間（ミリ秒）。 */
const quietAfter = 10_000;
/** 応答を待つのをやめ、次の定期取得に任せるまでの時間。起動直後の一覧は遅いことがあるので、長く待つ。 */
const giveUpAfter = 60_000;
/** 表示中より古い版を、保存先の復元とみなすまでの時間。 */
const rewindAfter = 10_000;

const noReply = text(
  '応答がありません。続く場合は、接続を確認してください。',
  'No response. If this continues, check the connection.',
);

/** 応答を待つ間の見張り。返り値を呼ぶと終える。 */
function watch(onQuiet: () => void, onGiveUp: () => void): () => void {
  const quiet = setTimeout(onQuiet, quietAfter);
  const giveUp = setTimeout(onGiveUp, giveUpAfter);
  return () => {
    clearTimeout(quiet);
    clearTimeout(giveUp);
  };
}

// 内容が同じなら前の参照を返し、定期取得のたびに画面を描き直さない。
function keep<T>(before: T, after: T): T {
  return JSON.stringify(before) === JSON.stringify(after) ? before : after;
}

const isDenied = (error: unknown): boolean => [401, 403].includes(statusOf(error) ?? 0);

type Placed = Pick<TaskRow, 'standing'> | undefined;

const sameStanding = (a: Placed, b: Placed): boolean =>
  a?.standing?.code === b?.standing?.code && a?.standing?.group === b?.standing?.group;

export function createConsoleStore(options: StoreOptions): ConsoleStore {
  const { api, login } = options;
  const listeners = new Set<() => void>();
  let state: Held = { ...empty, me: login, selected: options.initial };
  /** 最後に渡した状態と、そのときの言語。 */
  let last = { held: state, locale: locale(), view: present(state) };
  let active = false;
  /** 進行中の一覧の取得。入れ替わった後の応答は使わない。 */
  let round: AbortController | null = null;
  /** 今の一覧の取得が、quietAfter を過ぎても終わっていない。 */
  let stalled = false;
  let request: AbortController | null = null;
  let loading: string | null = null;
  /** 最後に始めた詳細の取得。 */
  let reading: Promise<void> = Promise.resolve();
  /** 表示中の詳細を頼んだときの一覧。これより後の変化だけが、詳細に入っていないことがある。 */
  let basis: TaskRow[] = [];
  /** 一覧と詳細がどちらも、表示中より古い版を返し始めた時刻。 */
  let behind: number | null = null;
  let older: AbortController | null = null;
  let range: TaskRange | null = null;
  let running: Promise<void> | null = null;
  let forced = false;
  let lastSeen: number | null = null;

  function getState(): ConsoleState {
    const current = locale();
    if (last.held !== state || last.locale !== current) {
      last = { held: state, locale: current, view: present(state) };
    }
    return last.view;
  }

  function patch(next: Partial<Held>): void {
    const keys = Object.keys(next) as (keyof Held)[];
    if (keys.every((key) => Object.is(state[key], next[key]))) return;
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function dropRound(): void {
    round?.abort();
    round = null;
  }

  function dropRequest(): void {
    request?.abort();
    request = null;
    loading = null;
  }

  function cancelOlder(): void {
    older?.abort();
    older = null;
    patch({ older: idle });
  }

  function erase(): void {
    dropRound();
    dropRequest();
    cancelOlder();
    range = null;
    basis = [];
    behind = null;
    patch(empty);
  }

  function deny(error: unknown): void {
    erase();
    tellDenied(options.onDenied, error);
  }

  async function identity(signal: AbortSignal): Promise<Creator | null> {
    // ログインの Cookie はほかのタブで替わることがある。確認できなければ、取得した内容も使わない。
    if (login) return loginCreator(await api.get<unknown>('/api/me', { signal }));
    // トークンの接続では利用者の表示は補助なので、取得できなくても一覧は使えるようにする。
    try {
      const me = await api.get<Creator | null>('/api/me', { signal });
      return typeof me?.name === 'string' ? me : state.me;
    } catch (error) {
      if (isDenied(error)) throw error;
      return state.me;
    }
  }

  /** 利用者が替わっていたら、前の内容を消して true を返す。 */
  function replaced(me: Creator | null): boolean {
    const known = login ?? state.me;
    if (!known || !me || creatorKey(known) === creatorKey(me)) return false;
    erase();
    options.onIdentityChange();
    return true;
  }

  function show(next: TaskRange): Pick<ConsoleState, 'rows' | 'damaged' | 'until'> {
    range = next;
    const { rows, damaged } = splitTasks(next.entries);
    return {
      rows: keep(state.rows, rows),
      damaged: keep(state.damaged, damaged),
      until: next.next?.updated ?? null,
    };
  }

  /**
   * 表示中より古い版は使わない。ただし、保存先を復元すると版は本当に戻る。表示した後に頼んだ
   * 一覧と詳細が、どちらも古い版を返し続けたときだけ、今の内容として受け取る。
   */
  function isCurrent({ task }: Detail): boolean {
    const shown = state.detail?.task.revision ?? 0;
    const listed = state.rows.find((row) => row.id === task.id)?.revision ?? shown;
    if (task.revision >= shown || listed >= shown) {
      behind = null;
      return task.revision >= shown;
    }
    behind ??= Date.now();
    return Date.now() - behind >= rewindAfter;
  }

  async function loadDetail(id: string): Promise<void> {
    dropRequest();
    const current = new AbortController();
    request = current;
    loading = id;
    const { rows } = state;
    const stale = () => request !== current || state.selected !== id;
    const settle = watch(
      () => {
        if (!stale()) patch({ detailError: noReply });
      },
      () => {
        if (request === current) dropRequest();
      },
    );
    try {
      const detail = await api.get<Detail>(`/api/tasks/${encodeURIComponent(id)}`, {
        signal: current.signal,
      });
      if (stale()) return;
      basis = rows;
      const shown = state.detail;
      patch({
        detail: isCurrent(detail) ? keep(shown, detail) : shown,
        detailError: '',
        detailGone: false,
      });
    } catch (error) {
      if (stale()) return;
      const status = statusOf(error);
      if (status === 401) deny(error);
      // 見られなくなった依頼の内容は残さない。
      else if (status === 403 || status === 404) {
        patch({ detail: null, detailError: keep(state.detailError, reasonOf(error)), detailGone: true });
      } else patch({ detailError: keep(state.detailError, reasonOf(error)) });
    } finally {
      settle();
      if (request === current) {
        request = null;
        loading = null;
      }
    }
  }

  function openDetail(id: string): Promise<void> {
    reading = loadDetail(id);
    return reading;
  }

  /** 定期取得した一覧と比べて、開いている詳細が古いか。 */
  function isOutdated(id: string): boolean {
    const { detail, rows } = state;
    if (state.detailError || !detail) return true;
    const find = (list: TaskRow[]) => list.find((row) => row.id === id);
    const row = find(rows);
    if (row && row.revision !== detail.task.revision) return true;
    // 応答を待つ時間のように、版が変わらずに状況だけが変わることもある。詳細を頼む前から
    // 食い違っていたなら、取り直しても変わらない。
    if (row && !sameStanding(row, detail) && !sameStanding(row, find(basis))) return true;
    return referencesChanged(detail, basis, rows);
  }

  async function pass(force: boolean): Promise<void> {
    if (!active) return;
    const current = new AbortController();
    const { signal } = current;
    round = current;
    stalled = false;
    const settle = watch(
      () => {
        if (round !== current) return;
        stalled = true;
        patch({ connection: 'offline', notice: noReply, lastSeen });
        // 待つ間に更新を求められていたら、続きを待たずに取り直す。
        if (forced) dropRound();
      },
      () => {
        if (round === current) dropRound();
      },
    );
    try {
      const held = range;
      const full = force || !state.catalog || state.connection === 'offline';
      const [catalog, me, list] = await Promise.all([
        full ? api.get<Catalog>('/api/catalog', { signal }) : state.catalog,
        full || login ? identity(signal) : state.me,
        api.get<TaskEntry[] | null>('/api/tasks', { signal }),
      ]);
      if (round !== current || replaced(me)) return;
      const received = list ?? [];
      lastSeen = Date.now();
      patch({
        // 待つ間に古い依頼が加わっていたら、一覧の方が新しいとは限らない。
        ...show(withLatest(range, received, range === held)),
        catalog: keep(state.catalog, catalog),
        me: keep(state.me, me),
        loaded: true,
        composing: !state.selected && (state.composing || received.length === 0),
        connection: 'online',
        notice: '',
      });
      const { selected } = state;
      if (!selected || (!force && (loading === selected || state.detailGone))) return;
      // 詳細の応答が遅くても、一覧の定期取得は止めない。
      if (force || isOutdated(selected)) void openDetail(selected);
    } catch (error) {
      if (round !== current) return;
      if (isDenied(error)) deny(error);
      else patch({ connection: 'offline', notice: keep(state.notice, reasonOf(error)), lastSeen });
    } finally {
      settle();
      if (round === current) round = null;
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
  // 応答が止まっているときは終わりを待たず、すぐに取り直す。
  async function sync(force = false): Promise<void> {
    if (!active) return;
    if (force) {
      forced = true;
      if (stalled) dropRound();
    }
    running ??= drain();
    await running;
    await reading;
  }

  async function reread(): Promise<boolean> {
    await sync(true);
    return active && state.connection === 'online';
  }

  async function select(id: string | null): Promise<void> {
    if (!active) return;
    if (id !== state.selected || !state.detail) {
      dropRequest();
      const composing = !id && state.loaded && state.rows.length + state.damaged.length === 0;
      patch({ selected: id, detail: null, detailError: '', detailGone: false, composing });
    }
    if (id) await openDetail(id);
  }

  async function loadOlder(): Promise<void> {
    const from = range?.next;
    if (!active || !from || older) return;
    const current = new AbortController();
    const { signal } = current;
    older = current;
    patch({ older: { loading: true, message: '' } });
    let message: Text | string;
    try {
      const [me, page] = await Promise.all([
        login ? identity(signal) : state.me,
        api.get<OlderTasks>(olderPath(from), { signal }),
      ]);
      if (older !== current || replaced(me)) return;
      if (range?.next === from) {
        patch(show(withOlder(range, page)));
        const { length } = page.rows;
        message = length
          ? text(`さらに ${length} 件を読み込みました。`, `Loaded ${length} more.`)
          : text('加える依頼はありませんでした。', 'There were no tasks to add.');
      } else {
        // 待っている間に一覧を読み直していると、読み込んだ分とつながらない。
        message = text(
          '一覧が大きく変わったため、使いませんでした。もう一度読み込んでください。',
          'The task list changed too much to add these tasks. Load them again.',
        );
      }
    } catch (error) {
      if (older !== current) return;
      if (isDenied(error)) return deny(error);
      message = reasonOf(error);
    }
    older = null;
    patch({ older: { loading: false, message } });
  }

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      active = true;
    },
    stop() {
      active = false;
      forced = false;
      dropRound();
      dropRequest();
      cancelOlder();
    },
    sync,
    reread,
    select,
    loadOlder,
    cancelOlder,
  };
}
