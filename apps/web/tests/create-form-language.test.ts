// 依頼フォームの日英。入力、選択、サーバーの原文は言語で変えず、出したままの案内は今の言語で読めるようにする。
// 日本語の残りは untranslated.test.ts が、送る値と送る前に止める理由は create-draft-language.test.ts が確かめる。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { failedNotice, NewTask, type NewTaskProps, replyProblem, sentNotice } from '@/features/create';
import { blank, type Draft, settle, toInput } from '@/features/create/draft';
import { type Seed, unfinishedFor, type UnfinishedStore } from '@/features/create/unfinished';
import { type Api, ApiError } from '@/lib/api';
import { setLanguage, text } from '@/lib/locale';
import type { Catalog, CatalogProject } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const inEnglish = <T>(act: () => T): T => {
  setLanguage('en');
  try {
    return act();
  } finally {
    setLanguage('ja');
  }
};

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base'],
  backends: ['docker'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const catalog: Catalog = {
  projects: {
    memo: project({ source: 'notes' }),
    remote: project({ source: 'github', github: 'example/remote' }),
    stock: project(),
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};
const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const inputOf = (value: Draft) => toInput(catalog, value, settle(catalog, value));

/** 同じ書きかけを、日本語、英語、日本語の順に描画する。作り直しても、入力と選択は同じになる。 */
function both(
  name: string,
  written: Partial<Draft> | null = null,
  props: Partial<NewTaskProps> = {},
  prepare: (store: UnfinishedStore, id: number) => void = () => {},
): { ja: string; en: string } {
  const unused = () => Promise.reject(new Error('描画だけでは通信しない'));
  const api: Api = { get: unused, post: unused, text: unused };
  const store = unfinishedFor(api);
  const seed: Seed = { refs: [], project: name, mode: '' };
  if (written) {
    const entry = store.open(seed);
    store.keep({ ...entry, project: name, draft: { ...entry.draft, ...written } });
    prepare(store, entry.id);
  }
  const render = () =>
    renderToStaticMarkup(
      createElement(NewTask, {
        api,
        catalog,
        initialRefs: [],
        initialProject: name,
        onCreated: () => {},
        onCancel: () => {},
        notify: () => {},
        refresh: unused,
        ...props,
      }),
    );
  const ja = render();
  const en = inEnglish(render);
  assert.deepEqual(controls(en), controls(ja));
  assert.equal(render(), ja);
  return { ja, en };
}

/** 欄とボタンの、言語によらない部分。 */
const controls = (html: string): string[] =>
  [...html.matchAll(/<(?:input|select|textarea|option|button)\b[^>]*>/g)].map(
    ([tag]) => tag.match(/ (?:name|type|value|checked|selected|disabled)="[^"]*"/g)?.join('') ?? '',
  );
const includesAll = (html: string, parts: string[]) => {
  for (const part of parts) assert.ok(html.includes(part), part);
};

test('書きかけの本文と選択を変えずに、見出し、欄、操作の名前を切り替える', () => {
  const written = { request: '在庫を直す', criteria: '負にしない', paths: 'src/a\nsrc/b' };
  const { ja, en } = both('stock', written);
  includesAll(ja, ['>新しい依頼</h1>', '>依頼する</button>', '変更できるパスを 2 件に限定']);
  includesAll(en, [
    '>New task</h1>',
    '>What do you want to achieve?</label>',
    '>Submit task</button>',
    '>Title and acceptance criteria</span>',
    '>Acceptance criteria (optional)</label>',
    '>Run settings and editable paths</span>',
    'Changes limited to 2 paths',
    '>Start with a blank form</button>',
    '>Back</button>',
    'and lead weighs the findings',
  ]);
  for (const html of [ja, en]) includesAll(html, ['>在庫を直す</textarea>', '>負にしない</textarea>']);
  assert.match(both('stock', { ...written, paths: 'src/a' }).en, /Changes limited to 1 path</);
  assert.match(both('stock', { ...written, mode: 'quick' }).en, />Acceptance criteria<\/label>/);
});

test('統括がない設定の観点と、選択が決まらない間の案内も切り替える', () => {
  includesAll(both('stock', null, { catalog: { ...catalog, orchestrator: '' } }).en, [
    'Review perspectives',
    'Acceptance criteria (required)',
    'Scope of changes',
    'Maintainability',
  ]);
  assert.match(both('').en, /Once you choose a project, this shows/);
  assert.match(
    both('memo', null, { initialMode: 'plan' }).en,
    /Once you choose another kind of task, this shows/,
  );
  assert.match(both('shop').en, /Once the current state of the project has been checked, this shows/);
  const child = both('', null, { initialRefs: ['a@1'] }).en;
  includesAll(child, [
    '>New task from this result</h1>',
    'Once the result you are continuing from has been checked',
  ]);
});

test('Issue では、前からある依頼を上書きしないことを、送信ボタンの説明としても送る前に示す', () => {
  const issues = [
    ['remote', '42', 'Issue number', 'example/remote'],
    ['shop', 'https://github.com/example/shop-api/issues/3', 'Issue URL', 'GitHub'],
  ] as const;
  for (const [name, issue, label, place] of issues) {
    const { ja, en } = both(name, { source: 'issue', issue, request: '在庫を直す' });
    includesAll(ja, [`${place} の Issue を読み込みます。「受け入れ条件」の見出しに`]);
    // 案内する見出しは、どちらの言語でも、サーバーが条件として読むもの。
    includesAll(en, [`Reads the Issue from ${place}. `, 'under the heading “Acceptance criteria”']);
    includesAll(en, [`>${label}</label>`, `value="${issue}"`, 'is not sent this time']);
    for (const [html, note] of [
      [ja, /<p id="([^"]+)"[^>]*>同じ Issue の依頼がすでにあれば、その依頼を上書きしません/],
      [en, /<p id="([^"]+)"[^>]*>If a task for the same Issue already exists, it is not overwritten/],
    ] as const) {
      const [, id = ''] = note.exec(html) ?? [];
      const [submit = ''] = /<button(?=[^>]* type="submit")[^>]*>/.exec(html) ?? [];
      const [, described = ''] = / aria-describedby="([^"]*)"/.exec(submit) ?? [];
      assert.ok(id && described.split(' ').includes(id), described);
    }
  }
  assert.doesNotMatch(both('remote').en, /same Issue already exists/);
});

test('送信中と、登録できたか分からない依頼の続け方を切り替え、題名は訳さない', () => {
  const written = { request: '在庫を直す' };
  const begin = (store: UnfinishedStore, id: number) => store.begin(id, inputOf(draft(written)));
  const sending = both('stock', written, {}, begin).en;
  assert.match(sending, /role="status"[^>]*>Sending “在庫を直す”\. It appears in the task list/);
  const unsure = both('stock', written, {}, (store, id) => {
    begin(store, id);
    store.fail(id, false);
  }).en;
  includesAll(unsure, [
    'could not confirm whether this task was registered',
    'does not create a second task',
    '>Send the same content again</button>',
    '>Rewrite as a separate task</button>',
  ]);
  assert.doesNotMatch(unsure, />Submit task</);
});

test('送った後の失敗も切り替えに追従し、日本語の原文と更新による断りの判定を保つ', () => {
  const error = new ApiError(409, text('版が違います', 'The revision has changed.'));
  const problem = replyProblem(error, true);
  assert.equal(problem.message, '版が違います');
  assert.equal(
    inEnglish(() => problem.message),
    'The revision has changed.',
  );
  assert.deepEqual([problem.outdated, problem.field], [true, undefined]);
  const raw = replyProblem(new ApiError(400, '対象がありません'), false);
  assert.equal(
    inEnglish(() => raw.message),
    '対象がありません',
  );

  const refused = failedNotice(error, false);
  assert.match(refused.ja, /^依頼は登録されませんでした.*版が違います$/);
  assert.match(refused.en, /^The task was not registered\. .*The revision has changed\.$/);
  const unsure = failedNotice(error, true);
  assert.match(unsure.ja, /^依頼を登録できたか確認できませんでした/);
  assert.match(unsure.en, /^Sacty could not confirm whether the task was registered/);
});

test('送信が済んだ知らせは、新しく登録したとは言わず、Issue では選択が反映されない場合を伝える', () => {
  const manual = { project: 'stock', title: '直す' };
  const issues = [
    { project: 'remote', issue: 42 },
    { project: 'shop', issue_url: 'https://github.com/example/shop-api/issues/3' },
  ];
  for (const opened of [true, false]) {
    for (const input of [manual, ...issues]) {
      const { ja, en } = sentNotice(input, opened);
      assert.doesNotMatch(ja, /登録|作成|作りました/);
      assert.doesNotMatch(en, /registered|created|new task/i);
    }
    for (const input of issues) {
      const { ja, en } = sentNotice(input, opened);
      assert.match(ja, /前からある依頼なら、今回の選択は反映されていないことがあります/);
      assert.match(en, /If it already existed, the choices you just made may not have been applied/);
    }
    assert.doesNotMatch(sentNotice(manual, opened).ja, /Issue|反映/);
  }
});
