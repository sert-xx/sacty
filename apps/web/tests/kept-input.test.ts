import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Dialog } from '@/components/ui/dialog';
import { ActionForm, type ActionSession } from '@/features/actions/action-form';
import { ApproveDialog } from '@/features/actions/approve-dialog';
import { canReopen, canReuseText } from '@/features/actions/available';
import { AmendDialog, AmendForm, RedirectDialog, RedirectForm } from '@/features/actions/change-dialogs';
import { RetryDialog } from '@/features/actions/confirm-dialogs';
import { DirectionDialog, DirectionForm } from '@/features/actions/direction-dialog';
import {
  describeFailure,
  describeStale,
  failureNote,
  formNotes,
  InputError,
  sendText,
  StaleTaskError,
} from '@/features/actions/request';
import { needsChoice, type UnsentInput, UnsentStore, unsentFor, unsentInputs } from '@/features/actions/unsent';
import type { Api } from '@/lib/api';
import type { Detail, Task } from '@/lib/types';

const task = (overrides: Partial<Task> = {}): Task => ({
  id: 'task-a',
  revision: 7,
  state: 'ready',
  stage: 'decide',
  input: {
    project: 'sample',
    title: '残数の表示を直す',
    request: '残数を 0 未満にしない',
    mode: 'auto',
    context: 'shared',
    backend: 'local',
    lenses: [],
  },
  created: 1,
  updated: 2,
  base: '0123456789ab',
  branch: 'main',
  demo: false,
  excluded: 0,
  agent_names: { decide: 'owner' },
  context_digest: 'context-a',
  candidate: {
    id: 'candidate-a',
    digest: 'digest-a',
    paths: ['src/a.ts', 'src/b.ts'],
    added: 2,
    deleted: 1,
    summary: '下限を設けた',
  },
  reworks: 0,
  max_reworks: 2,
  retries: 0,
  runs: 3,
  usage: { input_tokens: 0, output_tokens: 0 },
  traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  ...overrides,
});

const detail = (overrides: Partial<Task> = {}, rest: Partial<Omit<Detail, 'task'>> = {}): Detail => ({
  task: task(overrides),
  actions: ['revise', 'answer', 'amend', 'redirect', 'approve'],
  history: [],
  decision: { verdict: 'pass' },
  ...rest,
});

function fakeApi(reply: () => Promise<unknown>): Api {
  return {
    get: () => Promise.reject(new Error('unexpected get')),
    post: async <T>(): Promise<T> => (await reply()) as T,
    text: () => Promise.reject(new Error('unexpected text')),
  };
}

const failure = (status: number) => Object.assign(new Error('拒否しました'), { status });
const draft = (overrides: Partial<UnsentInput> = {}): UnsentInput => ({
  note: '土曜は除く',
  question: '',
  revision: 7,
  draft: true,
  ...overrides,
});

const unused = () => assert.fail('描画だけで呼ばれた');
const idle = () => fakeApi(async () => unused());
const sessionOf = (view: Detail, api: Api = idle()): ActionSession => ({
  api,
  detail: view,
  busy: false,
  run: unused,
  settle: unused,
  refresh: unused,
  close: unused,
  leave: unused,
});
const render = (element: ReactElement) => renderToStaticMarkup(createElement(Dialog, null, element));
const count = (html: string, part: string) => html.split(part).length - 1;

/** 承認を待つ提案。question は、承認の前に答える質問。 */
const proposal = (question: string, revision = 8): Detail => {
  const brief = { goal: '0 に保つ', criteria: ['超過なら 0'], approach: ['下限'], excludes: [], question };
  return detail({ state: 'proposal', stage: 'plan', revision, brief });
};
/** 再試行を待つ依頼。timeout は補足の欄を開き、ほかの問題はすぐに再試行する。 */
const stopped = (code: string, revision = 8): Detail =>
  detail(
    { state: 'blocked', stage: 'implement', revision, problem: { code, message: '止めました' } },
    { actions: ['retry'] },
  );

describe('書きかけの保持', () => {
  it('書くたびに残し、欄を空にしたら消す', () => {
    const store = new UnsentStore();
    store.write('task-a', 'amend', { note: '初稿', question: '条件を追加', revision: 7 });
    store.write('task-a', 'amend', { note: '改稿', question: '条件を追加', revision: 7 });
    assert.deepEqual(store.get('task-a', 'amend'), draft({ note: '改稿', question: '条件を追加' }));
    assert.equal(store.get('task-b', 'amend'), undefined);
    assert.equal(store.get('task-a', 'redirect'), undefined);
    store.write('task-a', 'amend', { note: '', question: '', revision: 7 });
    assert.equal(store.get('task-a', 'amend'), undefined);
  });

  it('受領を確認できない入力を、書き直しで書きかけに戻さない', () => {
    const store = new UnsentStore();
    store.keep('task-a', 'revise', { note: '送った文', question: '', revision: 6 });
    store.write('task-a', 'revise', { note: '直した文', question: '別の質問', revision: 7 });
    const kept = store.get('task-a', 'revise');
    assert.deepEqual([kept?.note, kept?.revision, kept?.draft], ['直した文', 6, undefined]);
  });

  it('先に扱いを選ぶのは、版が進んだ書きかけと、受領が不明な入力だけにする', () => {
    assert.equal(needsChoice(draft(), 7), false);
    assert.equal(needsChoice(draft(), 8), true);
    assert.equal(needsChoice(draft({ draft: undefined }), 7), true);
  });

  it('承認の前に、書きかけを「送信を確認できなかった入力」として示さない', () => {
    const store = new UnsentStore();
    store.keep('task-a', 'revise', draft());
    assert.deepEqual(unsentInputs(store, detail()), []);
  });
});

describe('文章を添える操作の送信', () => {
  const request = (api: Api, store: UnsentStore, live = task()) => ({
    api,
    store,
    opened: task(),
    live,
    kind: 'amend' as const,
    question: '条件を追加',
    input: { note: '土曜は除く' },
  });
  const fields = { criterion: '土曜は除く', replace: 0 };

  it('断られたことが確かなら書きかけ、応答がなければ受領が不明な入力として残す', async () => {
    for (const [error, kept] of [
      [failure(400), true],
      [failure(403), true],
      [failure(409), undefined],
      [new TypeError('failed'), undefined],
    ] as const) {
      const store = new UnsentStore();
      const api = fakeApi(() => Promise.reject(error));
      await assert.rejects(sendText(request(api, store), fields));
      assert.equal(store.get('task-a', 'amend')?.note, '土曜は除く');
      assert.equal(store.get('task-a', 'amend')?.draft, kept, String(error));
    }
  });

  it('版が進んでいたら送らず、送信済みかもしれない入力とは扱わない', async () => {
    const store = new UnsentStore();
    await assert.rejects(sendText(request(idle(), store, task({ revision: 8 })), fields), StaleTaskError);
    assert.deepEqual(store.get('task-a', 'amend'), draft({ question: '条件を追加' }));
  });

  it('先の送信が不明なら、次の送信が断られても不明なまま残す', async () => {
    const store = new UnsentStore();
    store.keep('task-a', 'amend', { note: '前の文', question: '', revision: 5 });
    const api = fakeApi(() => Promise.reject(failure(400)));
    await assert.rejects(sendText(request(api, store), fields));
    const kept = store.get('task-a', 'amend');
    assert.deepEqual([kept?.note, kept?.revision, kept?.draft], ['土曜は除く', 5, undefined]);
  });

  it('応答を待つ間は受領が不明とし、その間に書いた別の文章は、受理されても消さない', async () => {
    const store = new UnsentStore();
    let settle = () => {};
    const api = fakeApi(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({ id: 'task-a', revision: 8 });
        }),
    );
    store.write('task-a', 'amend', draft());
    const sending = sendText(request(api, store), fields);
    assert.equal(store.get('task-a', 'amend')?.draft, undefined);
    store.discard('task-a', 'amend');
    store.write('task-a', 'amend', draft({ note: '次の条件' }));
    settle();
    await sending;
    assert.equal(store.get('task-a', 'amend')?.note, '次の条件');
  });

  it('受理されたら消し、文章のない送信は、失敗しても何も残さない', async () => {
    const store = new UnsentStore();
    store.write('task-a', 'amend', draft());
    await sendText(
      request(
        fakeApi(async () => ({ id: 'task-a', revision: 8 })),
        store,
      ),
      fields,
    );
    assert.equal(store.get('task-a', 'amend'), undefined);
    const lost = fakeApi(() => Promise.reject(new TypeError('failed')));
    const blank = { ...request(lost, store), kind: 'redirect' as const, input: { note: '' } };
    await assert.rejects(sendText(blank, { mode: 'research' }));
    assert.equal(store.get('task-a', 'redirect'), undefined);
  });
});

describe('版が進んだときの案内', () => {
  it('文章が残ることと開き直せることは、どちらも確かなときだけ伝える', () => {
    assert.match(describeStale(true, true), /書いた文章は残ります.*再利用か破棄/);
    assert.match(describeStale(true, false), /今は入力欄を使えません.*閉じる前に写して/);
    assert.doesNotMatch(describeStale(true, false), /開き直す|再利用|残ります/);
    assert.doesNotMatch(describeStale(false, true), /残ります|再利用/);
  });

  it('送っていないことが確かなときは、送信を確認できないとは伝えない', () => {
    for (const keeps of [true, false])
      assert.match(describeFailure(new StaleTaskError(), keeps), /送信していません。最新の状態を確認/);
  });

  it('送信を止めた後も、文章を欄に戻せるかに合わせて案内を替える', () => {
    const cause = new StaleTaskError();
    const failed = { cause, kept: true };
    assert.equal(failureNote(failed, true, false), describeStale(true, false));
    assert.equal(failureNote(failed, true, true), describeStale(true, true));
    // 残す文章がなければ、再利用には触れない。
    assert.equal(failureNote(failed, false, true), describeFailure(cause, true));
  });

  it('サーバーに送った結果は言い替えず、再利用できることは、欄に戻せるときだけ伝える', () => {
    for (const cause of [failure(409), new TypeError('failed')]) {
      const failed = { cause, kept: true };
      assert.match(failureNote(failed, true, true), /^送信を確認できません。.*再利用か破棄/);
      // 失敗した後に欄を空にしても、残した入力を取り出せるようには伝えない。
      for (const keeps of [true, false]) {
        const note = failureNote(failed, keeps, false);
        assert.match(note, /^送信を確認できません。.*今は入力欄を使えません.*閉じる前に写して/);
        assert.doesNotMatch(note, /再利用|開き直す|送信していません/);
      }
    }
    for (const reusable of [true, false])
      assert.equal(failureNote({ cause: failure(400), kept: true }, true, reusable), '拒否しました');
  });

  it('版が進んだら、入力の不足より版違いを伝え、送った結果は消さずに並べる', () => {
    const missing = { cause: new InputError('内容を入力してください。'), kept: true };
    assert.deepEqual(formNotes(undefined, false, true, true), []);
    assert.deepEqual(formNotes(missing, false, true, true), ['内容を入力してください。']);
    for (const failed of [undefined, missing, { cause: new StaleTaskError(), kept: true }])
      assert.deepEqual(formNotes(failed, true, true, true), [describeStale(true, true)]);

    for (const cause of [failure(409), new TypeError('failed')]) {
      const failed = { cause, kept: true };
      const result = failureNote(failed, true, true);
      assert.deepEqual(formNotes(failed, false, true, true), [result]);
      const [first, second, ...more] = formNotes(failed, true, true, true);
      assert.equal(first, result);
      assert.match(second ?? '', /この内容のままでは送信できません。$/);
      assert.equal(more.length, 0);
    }
    // 結果の案内に閉じる手順がなければ、版違いの案内で補う。
    const refused = { cause: failure(400), kept: false };
    assert.deepEqual(formNotes(refused, true, false, true), ['拒否しました', describeStale(false, true)]);
  });

  it('質問が消えた承認と、すぐに始まる再試行には、文章を戻せないと判定する', () => {
    assert.equal(canReuseText('approve', proposal('祝日も対象ですか？')), true);
    assert.equal(canReuseText('approve', proposal('')), false);
    assert.equal(canReuseText('retry', stopped('timeout')), true);
    assert.equal(canReuseText('retry', stopped('environment')), false);
    assert.equal(canReuseText('revise', detail()), true);
    assert.equal(canReuseText('revise', detail({}, { actions: ['cancel'] })), false);
    // 質問が消えても、承認の画面は開ける。すぐに始まる再試行には、開く画面がない。
    assert.equal(canReopen('approve', proposal('')), true);
    assert.equal(canReopen('retry', stopped('environment')), false);
  });

  it('開いている間に欄がなくなったら、再利用を勧めず、操作の名前は変えない', () => {
    const show = (kind: 'approve' | 'retry', opened: Detail, live: Detail) => {
      const session = sessionOf(live);
      const props = { session, opened, kind, title: '送る', keepsInput: true, send: unused, children: null };
      return render(createElement(ActionForm, props));
    };
    const asked = proposal('土曜も対象ですか？', 7);
    const guided = stopped('timeout', 7);
    for (const html of [show('approve', asked, proposal('')), show('retry', guided, stopped('environment'))]) {
      assert.match(html, /今は入力欄を使えません.*閉じる前に写して/);
      assert.doesNotMatch(html, /再利用|開き直す/);
      assert.match(html, /<button[^>]*type="submit"[^>]*>送る<\/button>/);
    }
    for (const html of [
      show('approve', asked, proposal('祝日も対象ですか？')),
      show('retry', guided, stopped('timeout')),
    ])
      assert.match(html, /書いた文章は残ります.*再利用か破棄/);
  });
});

describe('開いている間に版が進んだ入力欄', () => {
  const props = (session: ActionSession) => ({
    session,
    opened: detail(),
    kind: 'revise' as const,
    title: '送る',
    keepsInput: true,
    send: unused,
    children: null,
  });
  const buttons = (html: string) => html.match(/<button[^>]*>/g) ?? [];

  it('送れないことを、警告と送信ボタンの両方で伝え、戻る操作と入力欄は止めない', () => {
    const html = render(createElement(ActionForm, props(sessionOf(detail({ revision: 8 })))));
    const [back = '', submit = ''] = buttons(html);
    assert.match(submit, /type="submit"/);
    assert.match(submit, /aria-disabled="true"/);
    const reason = submit.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(reason);
    const [, alert = ''] = html.split(`id="${reason}"`);
    assert.match(alert, /^[^>]*role="alert"[^>]*>.*この内容のままでは送信できません/s);
    assert.doesNotMatch(back, /aria-disabled="true"/);
    // 送信ボタンも、フォーカスを保つために disabled にはしない。
    assert.doesNotMatch(html, / disabled=""/);
  });

  it('同じ版なら、警告を出さず、送信ボタンも止めない', () => {
    const html = render(createElement(ActionForm, props(sessionOf(detail()))));
    assert.doesNotMatch(html, /role="alert"|aria-disabled="true"| disabled=""/);
  });

  it('ボタンを通らない送信も、版が違えば始めない', () => {
    const submit = (live: Detail) => {
      let runs = 0;
      let prevented = 0;
      const run = async () => {
        runs += 1;
      };
      const forms: ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>[] = [];
      const probe = () => {
        const form = ActionForm(props({ ...sessionOf(live), run }));
        forms.push(form);
        return form;
      };
      render(createElement(probe));
      const [form] = forms;
      assert.ok(form);
      form.props.onSubmit({
        preventDefault: () => {
          prevented += 1;
        },
      });
      return { runs, prevented };
    };
    assert.deepEqual(submit(detail()), { runs: 1, prevented: 1 });
    // 送らない場合も、ブラウザーの既定の送信でページを移さない。
    assert.deepEqual(submit(detail({ revision: 8 })), { runs: 0, prevented: 1 });
  });
});

describe('開き直した画面', () => {
  it('同じ版の書きかけは、選んだ項目と一緒に欄へ戻し、破棄もできるようにする', () => {
    const view = detail({}, { criteria: ['超過なら 0', '同数でも 0'] });
    const session = sessionOf(view);
    const store = unsentFor(session.api);
    store.keep('task-a', 'revise', draft({ paths: ['src/a.ts'] }));
    store.keep('task-a', 'amend', draft({ picks: { replace: 2, implement: 'review' } }));
    store.keep('task-a', 'redirect', draft({ picks: { mode: 'research' } }));

    const revise = render(createElement(DirectionDialog, { kind: 'revise', session }));
    // 絞り込みと、選んでいた 1 件。
    assert.equal(count(revise, 'checked=""'), 2);
    const amend = render(createElement(AmendDialog, { session }));
    assert.match(amend, /<option value="2" selected="">/);
    const redirect = render(createElement(RedirectDialog, { session }));
    assert.match(redirect, /<option value="research" selected="">/);
    for (const html of [revise, amend, redirect])
      assert.match(html, /まだ送信していません.*土曜は除く<\/textarea>.*破棄して書き直す/s);
  });

  it('版が進んだ書きかけは欄に入れず、再利用か破棄を先に選んでもらう', () => {
    const session = sessionOf(detail({ revision: 8 }));
    const kept = draft({ question: '土曜も対象ですか？', paths: ['src/a.ts'] });
    unsentFor(session.api).keep('task-a', 'revise', kept);
    const html = render(createElement(DirectionDialog, { kind: 'revise', session }));
    assert.doesNotMatch(html, /<textarea|type="submit"|送信を確認できなかった/);
    assert.match(html, /まだ送信していません。.*r7 から r8.*土曜は除く.*土曜も対象ですか？.*src\/a\.ts/s);
    assert.match(html, /戻る.*破棄する.*再利用する/s);
    // 描画しただけでは、残した入力を変えない。
    assert.equal(unsentFor(session.api).get('task-a', 'revise'), kept);
  });

  it('受領が不明な入力は、同じ版でも書きかけとは分けて、直後の記録と並べる', () => {
    const history = [{ revision: 8, at: 1, kind: 'amend', detail: '条件 1 を追加しました。土曜は除く' }];
    const session = sessionOf(detail({ revision: 8 }, { history }));
    unsentFor(session.api).keep('task-a', 'amend', { note: '土曜は除く', question: '', revision: 7 });
    const html = render(createElement(AmendDialog, { session }));
    assert.match(html, /送信を確認できなかった入力があります.*直後の記録.*条件 1 を追加しました/s);
    assert.doesNotMatch(html, /<textarea|まだ送信していません/);
  });

  it('別の依頼と別の接続には、書きかけを出さない', () => {
    const session = sessionOf(detail());
    unsentFor(session.api).keep('task-a', 'redirect', draft());
    const show = (view: Detail, api?: Api) =>
      render(createElement(RedirectDialog, { session: sessionOf(view, api) }));
    assert.match(show(detail(), session.api), /土曜は除く/);
    assert.doesNotMatch(show(detail({ id: 'task-b' }), session.api), /土曜は除く/);
    assert.doesNotMatch(show(detail()), /土曜は除く/);
  });

  it('使えなくなった操作は、書きかけが残っていても再利用させない', () => {
    const session = sessionOf(detail({ revision: 8 }, { actions: ['cancel'] }));
    unsentFor(session.api).keep('task-a', 'answer', draft());
    const html = render(createElement(DirectionDialog, { kind: 'answer', session }));
    assert.doesNotMatch(html, /再利用する|<textarea/);
    assert.match(html, /土曜は除く.*写してください.*破棄する/s);
  });

  it('提案の質問への回答は、今の提案に質問があるときだけ再利用できる', () => {
    const show = (question: string) => {
      const session = sessionOf(proposal(question));
      unsentFor(session.api).keep('task-a', 'approve', draft({ question: '土曜も対象ですか？' }));
      return render(createElement(ApproveDialog, { session }));
    };
    assert.match(show('祝日も対象ですか？'), /入力時の質問.*土曜も対象ですか？.*再利用する/s);
    assert.doesNotMatch(show(''), /再利用|<textarea/);
  });

  it('再試行の補足は、補足の欄が開くときだけ再利用できる', () => {
    const show = (code: string) => {
      const session = sessionOf(stopped(code));
      unsentFor(session.api).keep('task-a', 'retry', draft());
      return render(createElement(RetryDialog, { session }));
    };
    assert.match(show('timeout'), /土曜は除く.*再利用する/s);
    const direct = show('environment');
    assert.match(direct, /土曜は除く.*今は入力欄を使えません.*写してください/s);
    assert.doesNotMatch(direct, /再利用|<textarea|入力は残ります/);
  });

  it('同じ版で人が外した修正先の制限は、今の版が絞られていても戻さない', () => {
    const session = sessionOf(detail({ revision_paths: ['src/a.ts'] }));
    const store = unsentFor(session.api);
    const checked = () =>
      count(render(createElement(DirectionDialog, { kind: 'revise', session })), 'checked=""');
    // 新しく始める操作は、今の版の絞り込みと、その 1 件を選んだ状態から始める。
    assert.equal(checked(), 2);
    store.write('task-a', 'revise', { note: '土曜は除く', question: '', revision: 7, paths: undefined });
    assert.equal(checked(), 0);
  });
});

describe('違う版で再利用した入力欄', () => {
  const form = { resumed: true, onDiscard: unused };

  it('前の版で選んだファイルは選び直してもらい、絞っていたことは残す', () => {
    const session = sessionOf(detail({ revision: 8 }));
    const shown = (paths?: string[]) =>
      render(createElement(DirectionForm, { kind: 'revise', session, ...form, kept: draft({ paths }) }));
    const limited = shown(['src/a.ts']);
    assert.equal(count(limited, 'checked=""'), 1);
    assert.match(limited, /r8）に合うか確認.*前の版での選択は引き継いでいません.*土曜は除く<\/textarea>/s);
    assert.equal(count(shown(), 'checked=""'), 0);
  });

  it('今の版が絞り込まれていても、前の版の文章には選択を補わない', () => {
    const session = sessionOf(detail({ revision: 8, revision_paths: ['src/a.ts'] }));
    const checked = (kept?: UnsentInput) =>
      count(render(createElement(DirectionForm, { kind: 'revise', session, ...form, kept })), 'checked=""');
    // 絞り込みだけが有効で、ファイルは未選択。このままでは送れない。
    assert.equal(checked(draft({ paths: ['src/a.ts'] })), 1);
    assert.equal(checked(draft()), 1);
    // 新しく始める操作は今の版の絞り込みから、同じ版の書きかけは書いたときの選択から始める。
    assert.equal(checked(), 2);
    assert.equal(checked(draft({ revision: 8, paths: ['src/a.ts', 'src/b.ts'] })), 3);
    assert.equal(checked(draft({ revision: 8 })), 0);
  });

  it('条件の変更方法と受け取りたい成果は、今の版の初期値に戻す', () => {
    const session = sessionOf(detail({ revision: 8 }, { criteria: ['超過なら 0', '同数でも 0'] }));
    const picked = draft({ question: '条件 2「同数でも 0」を差し替え', picks: { replace: 2 } });
    const amend = render(createElement(AmendForm, { session, ...form, kept: picked }));
    assert.match(amend, /入力時の選択.*条件 2「同数でも 0」を差し替え.*<option value="0" selected="">/s);
    assert.doesNotMatch(amend, /<option value="2" selected="">/);
    const redirected = draft({ picks: { mode: 'research' } });
    const redirect = render(createElement(RedirectForm, { session, ...form, kept: redirected }));
    assert.match(redirect, /<option value="ask" selected="">/);
  });
});
