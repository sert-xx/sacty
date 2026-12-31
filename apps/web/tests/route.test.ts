import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  createTrail,
  homeRoute,
  nextPlace,
  placeOf,
  readRoute,
  searchOf,
  stepsHome,
  type Entries,
  type Route,
} from '../src/features/shell/route';
import { userChanged } from '../src/lib/api';

const none: Entries = new Map();
const task: Route = { name: 'task', id: 'a' };
const blank: Route = { name: 'new', refs: [] };
const cited: Route = { name: 'new', refs: ['report@3'], mode: 'plan' };

const origin = 'http://127.0.0.1:8080';

/** 手前にほかのサイトの履歴がある、偽のブラウザー。移動の結果は、本物と同じく後から届く。 */
function openBrowser(path = '/') {
  const first = (address: string): { url: URL; state: unknown } => ({ url: new URL(address), state: null });
  const visits = [first('https://other.example.test/'), first(origin + path)];
  const moves: number[] = [];
  const listeners = new Set<() => void>();
  let at = 1;

  const visit = (state: unknown, address: string) => ({
    url: new URL(address, visits[at].url),
    state: structuredClone(state),
  });
  const value = {
    get location() {
      return visits[at].url;
    },
    history: {
      get state() {
        return visits[at].state;
      },
      pushState(state: unknown, _title: string, address: string) {
        visits.splice(at + 1, visits.length, visit(state, address));
        at += 1;
      },
      replaceState(state: unknown, _title: string, address: string) {
        visits[at] = visit(state, address);
      },
      go(delta: number) {
        moves.push(delta);
      },
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    setTimeout: (run: () => void, delay: number) => setTimeout(run, delay),
    clearTimeout: (timer?: NodeJS.Timeout) => {
      if (timer) clearTimeout(timer);
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value });

  const arrive = () => {
    for (const delta of moves.splice(0)) {
      if (!visits[at + delta]) continue;
      at += delta;
      for (const listener of listeners) listener();
    }
  };
  return {
    arrive,
    /** ブラウザーの「戻る」と「進む」。 */
    go(delta: number) {
      moves.push(delta);
      arrive();
    },
    /** 件数の上限で、古い履歴を押し出す。 */
    forget(count: number) {
      visits.splice(0, count);
      at -= count;
    },
    address: () => visits[at].url.href,
    states: () => JSON.stringify(visits.map(({ state }) => state)),
  };
}

/** 新しい接続か、再読み込みした後の画面。 */
function connect() {
  const trail = createTrail();
  let route = trail.current();
  const stop = trail.follow((next) => {
    route = next;
  });
  return { ...trail, stop, route: () => route };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'window');
});

test('アドレスから画面を開き直し、引用と開発の指定は接続中の記録からだけ読む', () => {
  for (const route of [homeRoute, task, blank]) {
    assert.deepEqual(readRoute(searchOf(route), null, none), route);
  }
  const entries: Entries = new Map([['x', { depth: 2, home: 0, route: cited }]]);
  const state = { sacty: { id: 'x', cited: true } };
  assert.deepEqual(readRoute('?new', state, entries), cited);
  assert.deepEqual(readRoute('?new', state, none), homeRoute);
  assert.deepEqual(readRoute('?new&refs=report@3&mode=plan', null, none), blank);
  assert.deepEqual(readRoute('?task=..', null, none), homeRoute);
});

test('壊れた履歴の値から、引用も戻る位置も読まない', () => {
  const broken = [
    'x',
    1,
    { sacty: null },
    { sacty: 'x' },
    { sacty: { id: {}, depth: 99, home: 0 } },
    { sacty: { id: 'gone', depth: -5, home: Number.NaN } },
    { sacty: { depth: 2, home: 0, refs: ['report@3'], mode: 'plan' } },
  ];
  for (const state of broken) {
    assert.deepEqual(readRoute('?new', state, none), blank);
    assert.deepEqual(readRoute('?task=a', state, none), task);
    assert.deepEqual(placeOf('?task=a', state, none), { depth: 0, home: -1 });
  }
});

test('一覧から来たときだけ、履歴を戻って一覧へ帰る', () => {
  const list = placeOf('', null, none);
  assert.equal(stepsHome(list), 0);
  const second = nextPlace(nextPlace(list, task, false), task, false);
  assert.deepEqual(second, { depth: 2, home: 0 });
  assert.equal(stepsHome(second), 2);
  // 作成画面を、登録できた依頼に置き換えても、戻る先は変わらない。
  assert.equal(stepsHome(nextPlace(second, task, true)), 2);
  assert.equal(stepsHome(nextPlace(second, homeRoute, false)), 0);

  // 直リンクの手前と、履歴の上限で消えたかもしれない一覧には戻らない。
  assert.equal(stepsHome(placeOf('?task=a', null, none)), null);
  assert.equal(stepsHome({ depth: 40, home: 0 }), null);
  assert.equal(stepsHome(nextPlace(list, task, true)), null);
});

test('引用と開発の指定をブラウザーの履歴に書かず、同じ接続で戻ったときだけ復元する', () => {
  const browser = openBrowser();
  const view = connect();
  view.open(cited);
  view.open(task);
  assert.doesNotMatch(browser.states(), /report|plan/);
  assert.equal(browser.address(), `${origin}/?task=a`);

  browser.go(-1);
  assert.deepEqual(view.route(), cited);
  view.stop();
});

test('接続の変更や再読み込みの後に戻っても、前の引用を復元せず、一覧を開く', () => {
  const browser = openBrowser();
  const before = connect();
  before.open(cited);
  before.open(task);
  before.stop();

  // 依頼の直リンクは使えるまま。
  const after = connect();
  assert.deepEqual(after.route(), task);
  browser.go(-1);
  assert.deepEqual(after.route(), homeRoute);
  assert.equal(browser.address(), `${origin}/`);

  // 引用のある作成画面で再読み込みしたとき。
  after.open(cited);
  after.stop();
  const reloaded = connect();
  assert.deepEqual(reloaded.route(), homeRoute);
  assert.equal(browser.address(), `${origin}/`);

  // 引用のない作成画面は、失うものがないので開き直せる。
  reloaded.open(blank);
  reloaded.stop();
  const last = connect();
  assert.deepEqual(last.route(), blank);
  last.stop();
});

test('前の接続の操作が遅れて終わっても、今の画面とアドレスを変えない', () => {
  const browser = openBrowser();
  const before = connect();
  before.open({ name: 'task', id: 'b' });
  before.stop();
  const after = connect();
  before.open(task);
  before.home();
  before.back();
  browser.arrive();
  assert.equal(browser.address(), `${origin}/?task=b`);
  assert.deepEqual(after.route(), { name: 'task', id: 'b' });
  after.stop();
});

test('続けて戻っても、手前にあるほかのサイトへ出ない', () => {
  const browser = openBrowser();
  const view = connect();
  view.open(task);
  view.home();
  view.home();
  view.back();
  browser.arrive();
  view.back();
  browser.arrive();
  assert.equal(browser.address(), `${origin}/`);
  assert.deepEqual(view.route(), homeRoute);
  view.stop();

  // 直リンクの手前には、この画面の履歴がない。
  const direct = openBrowser('/?task=a');
  const linked = connect();
  linked.back();
  direct.arrive();
  assert.equal(direct.address(), `${origin}/`);
  assert.deepEqual(linked.route(), homeRoute);
  linked.stop();
});

test('戻る先が履歴の上限で消えていたら、一覧を開く', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const browser = openBrowser();
  const view = connect();
  view.open(task);
  browser.forget(2);
  view.home();
  browser.arrive();
  assert.deepEqual(view.route(), task);
  t.mock.timers.tick(1000);
  assert.deepEqual(view.route(), homeRoute);
  assert.equal(browser.address(), `${origin}/`);
  view.stop();
});

test('利用者が替わった案内で、送信していないと言い切らない', () => {
  assert.doesNotMatch(userChanged, /送信していません/);
  assert.match(userChanged, /処理済みの場合があります/);
});
