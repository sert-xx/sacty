// 画面の切り替えと、アドレス・ブラウザーの履歴の対応。

import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'task'; id: string }
  // 引用する版と、開発へ進むと明示したこと。推測できる値ではないので、アドレスからは読まない。
  | { name: 'new'; refs: string[]; mode?: 'plan'; follow?: import('../create/unfinished').FollowUp };

/** この画面が履歴の何番目か。home は直近の一覧の位置で、手前に一覧がなければ -1。 */
export type Place = { depth: number; home: number };

/** 開いた画面の記録。ブラウザーの履歴に付けた識別子で引く。 */
export type Entries = ReadonlyMap<unknown, Place & { route: Route }>;

export const homeRoute: Route = { name: 'home' };

export function taskFromSearch(search: string): string | null {
  const id = new URLSearchParams(search).get('task') ?? '';
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

export function readRoute(search: string, state: unknown, entries: Entries): Route {
  const id = taskFromSearch(search);
  if (id) return { name: 'task', id };
  if (!new URLSearchParams(search).has('new')) return homeRoute;
  const mark = markOf(state);
  const known = entries.get(mark.id)?.route;
  if (known?.name === 'new') return known;
  // 引用や開発の指定を失った作成画面は、同じ依頼の続きに見せず、一覧にする。
  return mark.cited ? homeRoute : { name: 'new', refs: [] };
}

/** 一覧なら空。 */
export function searchOf(route: Route): string {
  if (route.name === 'task') return `?task=${encodeURIComponent(route.id)}`;
  return route.name === 'new' ? '?new' : '';
}

// 履歴の状態は再読み込みや利用者の交代の後も残るので、識別子と、引用や開発の指定があったことだけを入れる。
// Next.js も同じ状態に自分の値を加えるので、名前を付けて分ける。
function markOf(state: unknown): { id: unknown; cited: boolean } {
  const mark = field(state, 'sacty');
  return { id: field(mark, 'id'), cited: Boolean(field(mark, 'cited')) };
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
}

/** 記録がない画面では、手前にこの画面の履歴があるとみなさない。 */
export function placeOf(search: string, state: unknown, entries: Entries): Place {
  const known = entries.get(markOf(state).id);
  if (known) return { depth: known.depth, home: known.home };
  return { depth: 0, home: readRoute(search, state, entries).name === 'home' ? 0 : -1 };
}

export function nextPlace({ depth, home }: Place, next: Route, replace: boolean): Place {
  const at = replace ? depth : depth + 1;
  if (next.name === 'home') return { depth: at, home: at };
  return { depth: at, home: home === at ? -1 : home };
}

// 履歴の件数には上限があり、押し出された一覧へは戻れない。
const maxSteps = 30;

/** 直近の一覧まで戻る数。履歴では戻れないなら null。 */
export function stepsHome({ depth, home }: Place): number | null {
  return home < 0 || depth - home > maxSteps ? null : depth - home;
}

/** 接続や利用者が替わったときに、開いていた依頼を次の画面へ引き継がない。 */
export function resetAddress(): void {
  if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
}

// 前の接続や再読み込み前の履歴と重ならない値。randomUUID は HTTPS かローカルでしか使えない。
const newId = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

/** 戻る操作の結果を待つ時間（ミリ秒）。 */
const moveTimeout = 1000;

export type Navigator = {
  route: Route;
  open: (next: Route, replace?: boolean) => void;
  /** 一覧から来ていれば履歴を戻り、ブラウザーの「戻る」と同じ結果にする。 */
  home: () => void;
  back: () => void;
};

type Trail = Omit<Navigator, 'route'> & {
  current: () => Route;
  /** 移った画面を知らせる。返り値を呼んだ後は、遅れて届いた操作でも画面を移さない。 */
  follow: (listener: (route: Route) => void) => () => void;
};

/** 接続 1 つ分の移動。引用と位置の記録はこの中にだけ持ち、ほかの接続や再読み込みの後には渡さない。 */
export function createTrail(): Trail {
  const entries = new Map<unknown, Place & { route: Route }>();
  let show: ((route: Route) => void) | null = null;
  let moving: number | undefined;

  const current = () => readRoute(window.location.search, window.history.state, entries);
  const place = () => placeOf(window.location.search, window.history.state, entries);

  const settle = () => {
    window.clearTimeout(moving);
    moving = undefined;
  };
  // 一覧を表示しているのに、開けなかった画面のアドレスを残さない。
  const tidy = () => {
    if (current().name === 'home') resetAddress();
  };

  const open = (next: Route, replace = false) => {
    if (!show) return;
    settle();
    if (JSON.stringify(current()) === JSON.stringify(next)) return;
    const id = newId();
    entries.set(id, { ...nextPlace(place(), next, replace), route: next });
    const cited = next.name === 'new' && (next.refs.length > 0 || next.mode !== undefined);
    const state = { sacty: { id, cited } };
    const address = window.location.pathname + searchOf(next);
    if (replace) window.history.replaceState(state, '', address);
    else window.history.pushState(state, '', address);
    show(next);
  };

  const move = (steps: number) => {
    // 移り終える前に続けて押されても、戻りすぎてほかのサイトへ出ない。
    if (!show || moving !== undefined) return;
    // 上限で押し出された履歴へは移れず、通知も届かない。そのときは一覧を開く。
    moving = window.setTimeout(() => open(homeRoute), moveTimeout);
    window.history.go(-steps);
  };

  const home = () => {
    const steps = stepsHome(place());
    if (steps === null) open(homeRoute);
    else if (steps > 0) move(steps);
  };

  const back = () => {
    if (place().depth > 0) move(1);
    else home();
  };

  const follow = (listener: (route: Route) => void) => {
    const restore = () => {
      settle();
      tidy();
      listener(current());
    };
    show = listener;
    tidy();
    window.addEventListener('popstate', restore);
    return () => {
      settle();
      show = null;
      window.removeEventListener('popstate', restore);
    };
  };

  return { current, follow, open, home, back };
}

/** 接続ごとに作り直す部品で使う。 */
export function useRoute(): Navigator {
  const [trail] = useState(createTrail);
  const [route, setRoute] = useState(trail.current);
  useEffect(() => trail.follow(setRoute), [trail]);
  return { route, open: trail.open, home: trail.home, back: trail.back };
}
