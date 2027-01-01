// 依頼の入力の点検、送る前の説明、変更点の日英。言語で変えてよいのは画面の案内だけで、
// 送る値、サンプル、サーバーの原文、断りの見分けは変えない。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  blank,
  check,
  demoNote,
  type Draft,
  draftNote,
  environmentOptions,
  isOutdated,
  isRefused,
  lostChoice,
  messageOf,
  modeLabels,
  modeNote,
  modeNotes,
  needsReread,
  type Problem,
  rememberTarget,
  sample,
  scopeNote,
  sendNote,
  settle,
  targetField,
  titleOfRef,
  toInput,
} from '@/features/create/draft';
import {
  MissingOrigin,
  NoProjects,
  ProjectBrief,
  ProjectReread,
  ProjectUpdate,
} from '@/features/create/project-brief';
import { changesBetween, targetPlace } from '@/features/create/registered';
import { type Seed, unfinishedFor } from '@/features/create/unfinished';
import { follow, type ProjectLook, replacement } from '@/features/create/use-project';
import { compare, type Shown, shownOf, updatesBetween } from '@/features/create/use-shown';
import { type Api, ApiError, createApi } from '@/lib/api';
import { locale, setLanguage } from '@/lib/locale';
import type {
  Catalog,
  CatalogProject,
  NewTaskInput,
  ProjectPreview,
  RegisteredProject,
  TargetDefinition,
} from '@/lib/types';

const originalFetch = globalThis.fetch;
const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
  else Reflect.deleteProperty(globalThis, 'location');
  Reflect.deleteProperty(globalThis, 'window');
  setLanguage('ja');
});

const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。（）「」]/u;

const inEnglish = <T>(act: () => T): T => {
  setLanguage('en');
  try {
    return act();
  } finally {
    setLanguage('ja');
  }
};

/** 英語の案内に残ってよい日本語は、data に挙げた原文だけ。 */
function assertEnglish(words: string, data: string[] = []): void {
  let rest = words;
  for (const value of data) {
    assert.ok(words.includes(value), value);
    rest = rest.replaceAll(value, '');
  }
  assert.doesNotMatch(rest, japanese);
}

const project = (change: Partial<CatalogProject> = {}): CatalogProject => ({
  environments: [],
  pages: [],
  source: '',
  branch: 'main',
  github: '',
  contexts: ['base'],
  backends: ['docker', 'trial'],
  source_paths: [],
  allowed_paths: [],
  max_files: 0,
  max_lines: 0,
  ...change,
});
const catalog: Catalog = {
  projects: {
    equipped: project({ environments: ['node', 'sample'], backends: ['docker'] }),
    memo: project({ source: 'notes', backends: ['docker'] }),
    remote: project({
      source: 'github',
      github: 'example/remote',
      source_paths: ['src'],
      allowed_paths: ['src/a', 'src/b'],
      max_files: 8,
      pr_first: true,
    }),
    stock: project(),
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: {
    docker: { kind: 'docker', demo: false, demo_environments: ['sample'] },
    trial: { kind: 'docker', demo: true },
  },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator: 'lead',
  manage: false,
  git_profiles: [],
};

const limited = { code: 'forbidden', message: '使える作業環境がありません' } as const;
const fault = { code: 'invalid', message: 'repositories.yaml を直してください' } as const;
const shop = (
  names: string[],
  change: Partial<ProjectPreview> = {},
  target: Partial<TargetDefinition> = {},
): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: Object.fromEntries(
      names.map((name) => [name, { repository: `https://github.com/example/shop-${name}`, ...target }]),
    ),
  },
  ...change,
});

const draft = (change: Partial<Draft> = {}): Draft => ({ ...blank(), project: 'stock', ...change });
const planOf = (change: Partial<Draft>, preview?: ProjectPreview, settings = catalog) =>
  settle(settings, draft(change), undefined, preview);
const problemOf = (change: Partial<Draft>, preview?: ProjectPreview, settings = catalog) =>
  check(draft(change), planOf(change, preview, settings));
const onShop = (change: Partial<Draft> = {}): Partial<Draft> => ({ project: 'shop', ...change });
const issueUrl = 'https://github.com/example/shop-api/issues/7';

const token = 'test-operator-token-000000';

/** サーバーの断りを、画面と同じ通信路で受け取る。 */
async function refusedBy(status: number, message: string): Promise<ApiError> {
  Object.defineProperty(globalThis, 'location', {
    value: new URL('http://127.0.0.1:8080/'),
    configurable: true,
  });
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: message }), {
      status,
      headers: { 'Content-Type': 'application/json', 'X-Sacty-Error': '1' },
    });
  const error: unknown = await createApi(token)
    .post('/api/tasks', {})
    .then(
      () => '断られるはずの依頼が成功しました',
      (reason: unknown) => reason,
    );
  assert.ok(error instanceof ApiError, String(error));
  return error;
}

const deleted = '指定した対象は repositories.yaml にありません。選べる対象: web';

test('API の断りは、画面の言語によらずサーバーの原文で見分け、表示だけを今の言語にする', async () => {
  const outdated: [number, string][] = [
    [400, deleted],
    [
      409,
      '実行先、作業環境の候補、またはイメージが、確認した後に更新されました。内容を確認し直してから依頼してください',
    ],
    [409, 'プロジェクトの内容を確認し直し、規約の指定を外してから依頼してください'],
  ];
  const others: [number, string][] = [
    [400, '作業環境 node は使えません（未登録）。別の作業環境を選ぶか、運用者に登録を確認してください'],
    [400, '入力の誤りです。指定した対象は一覧にありません'],
    [409, '同じ依頼キーで異なる依頼が登録されています'],
    // 登録できたか分からない失敗を、読み直せば済む断りとして扱わない。
    [503, 'AI の送信先が、確認した後に更新されました'],
  ];
  for (const language of ['ja', 'en'] as const) {
    for (const [status, message] of outdated) {
      setLanguage(language);
      const error = await refusedBy(status, message);
      assert.deepEqual([isOutdated(error), needsReread(error), isRefused(error)], [true, true, true], message);

      // 受け取った後に切り替えても、判定は同じで、文だけが替わる。
      setLanguage('en');
      assert.equal(isOutdated(error), true);
      assert.match(messageOf(error), /^[A-Z][^“]*“/);
      assertEnglish(messageOf(error), [message]);
      setLanguage('ja');
      assert.equal(isOutdated(error), true);
      assert.equal(messageOf(error), message);
    }
    setLanguage(language);
    for (const [status, message] of others)
      assert.equal(isOutdated(await refusedBy(status, message)), false, message);
  }

  // 資格情報を含む原文は隠されるので、更新による断りとは言わず、エラーを残す。
  setLanguage('en');
  const hidden = await refusedBy(400, `指定した対象は ${token} にありません`);
  assert.deepEqual([isOutdated(hidden), needsReread(hidden)], [false, true]);
  assert.ok(!messageOf(hidden).includes(token));
  assertEnglish(messageOf(new Error('不明')));
});

test('英語の画面で対象が削除されても、読み直して変更点を示し、選び直すまで別の対象で送らない', async () => {
  setLanguage('en');
  const writing = draft(
    onShop({ mode: 'plan', request: '在庫を直す', criteria: '負にしない', paths: 'src/a' }),
  );
  const before = shop(['api']);
  const first = settle(catalog, writing, undefined, before);
  assert.deepEqual([first.registered?.target, check(writing, first)], ['api', null]);

  const error = await refusedBy(400, deleted);
  const after = shop(['web'], { preview: 'p2' });
  const read = follow(follow(null, { key: 'shop#0', project: 'shop', preview: before }), {
    key: 'shop#1',
    project: 'shop',
    preview: after,
  });
  assert.deepEqual(read.changes, ['Repository web was added', 'Repository api was removed']);
  // 変更点を示せたら、同じ理由のエラーを重ねない。
  const look: ProjectLook = { loading: false, reload: () => {}, preview: after, changes: read.changes };
  assert.equal(replacement({ message: messageOf(error), outdated: isOutdated(error) }, look), '');

  const kept = rememberTarget(writing, first);
  assert.deepEqual(kept, { ...writing, shown: 'api' });
  const stopped = check(kept, settle(catalog, kept, undefined, after));
  assert.deepEqual(
    [stopped?.field, stopped?.message],
    ['target', 'Repository api cannot be used right now. Choose again.'],
  );

  const chosen = { ...kept, target: 'web', shown: '' };
  const plan = settle(catalog, chosen, undefined, after);
  assert.equal(check(chosen, plan), null);
  assert.deepEqual(toInput(catalog, chosen, plan), {
    project: 'shop',
    mode: 'plan',
    backend: 'docker',
    preview: 'p2',
    target: 'web',
    allowed_paths: ['src/a'],
    title: '在庫を直す',
    request: '在庫を直す',
    criteria: ['負にしない'],
  });
});

/** ブラウザーの言語に従う設定で開く。 */
function browse(languages: string[]): void {
  Object.defineProperty(globalThis, 'window', {
    value: { navigator: { language: languages[0], languages } },
    configurable: true,
  });
  setLanguage('browser');
}

test('ブラウザーの言語がどれでも、送る値とサンプルは同じにする', () => {
  const cases: [Partial<Draft>, ProjectPreview?][] = [
    [{ request: '在庫を直す。詳しく', criteria: '負にしない\n0 を返す', paths: 'src', refs: ['a@1'] }],
    // 題名を作れない本文と作業環境の確認には、決まった日本語の題名を送る。
    [{ request: '…' }],
    [{ project: 'equipped', mode: 'prepare', environment: 'node' }],
    [{ project: 'remote', source: 'issue', issue: ' 42 ' }],
    [onShop({ source: 'issue', issue: issueUrl }), shop(['api', 'web'])],
    [onShop({ mode: 'plan', target: 'web', request: 'Fix the stock' }), shop(['api', 'web'])],
  ];
  const sentIn = (languages: string[]): { inputs: NewTaskInput[]; example: Draft | null } => {
    browse(languages);
    const inputs = cases.map(([change, preview]) => toInput(catalog, draft(change), planOf(change, preview)));
    return { inputs, example: sample(catalog) };
  };
  const expected = sentIn(['ja-JP', 'en-US']);
  assert.equal(locale(), 'ja');
  assert.deepEqual(
    expected.inputs.map(({ title }) => title),
    ['在庫を直す。詳しく', '新しい依頼', '実装前の作業環境を確認', undefined, undefined, 'Fix the stock'],
  );
  assert.equal(expected.example?.title, '在庫を超える出庫で残数が負になる');
  for (const languages of [['en-US'], ['fr-FR', 'en-GB', 'ja'], ['de-DE']]) {
    assert.deepEqual(sentIn(languages), expected);
    assert.equal(locale(), 'en');
  }
});

test('言語を切り替えても書きかけを保ち、再読み込みした後と新しい依頼には、前の入力も案内も混ぜない', () => {
  const connect = (): Api => {
    const unused = () => Promise.reject(new Error('通信しない'));
    return { get: unused, post: unused, text: unused };
  };
  const api = connect();
  const store = unfinishedFor(api);
  const seed: Seed = { refs: [], project: 'stock', mode: '' };
  const entry = store.open(seed);
  const writing: Draft = { ...entry.draft, paths: 'src', criteria: '同じ\n同じ', request: '在庫を直す' };
  store.keep({ ...entry, project: 'stock', draft: writing });

  const clean = { ...blank(), project: 'stock' };
  for (const language of ['en', 'ja', 'en'] as const) {
    setLanguage(language);
    const { draft: kept } = unfinishedFor(api).open(seed);
    assert.equal(check(kept, settle(catalog, kept))?.field, 'criteria');
    assert.deepEqual(kept, writing);
    assert.deepEqual(store.fresh(seed).draft, clean);
    // 再読み込みでは、接続から作り直す。
    assert.deepEqual(unfinishedFor(connect()).open(seed).draft, clean);
  }
});

test('送る前に止めた理由は、同じ欄のまま今の言語で読め、登録名とサーバーの理由は変えない', () => {
  const unusable = {
    ...catalog,
    projects: {
      stock: project({
        environments: ['node'],
        runs: { docker: { preview: 'all', environments: {}, missing: { node: '登録がありません' } } },
      }),
    },
  };
  const cases: [Problem | null, Problem['field'], RegExp, string[]?][] = [
    [problemOf({ project: '' }), 'project', /^Choose a project/],
    [problemOf({ project: '', refs: ['a@1'] }), 'project', /^Check the project/],
    [problemOf({}, undefined, { ...catalog, projects: {}, registered: {} }), 'project', /with your operator/],
    [problemOf(onShop()), 'project', /once the current state of the project has been checked/],
    [
      problemOf(onShop(), shop(['api'], { context_fault: fault })),
      'project',
      /rules cannot be read/,
      [fault.message],
    ],
    [
      problemOf(onShop({ mode: 'plan', target: 'web' }), shop(['api', 'web'], { read_only: { web: limited } })),
      'target',
      /^Repository web can be used only for consultation and research/,
      [limited.message],
    ],
    [
      problemOf({ environment: 'node' }, undefined, unusable),
      'environment',
      /^Environment node cannot be used right now\. Choose again\. /,
      ['登録がありません'],
    ],
    [problemOf({ context: 'gone' }), 'context', /^Rules gone cannot be used right now\. Choose again\.$/],
    [problemOf({ backend: 'gone' }), 'backend', /^Backend gone cannot be used right now\. Choose again\.$/],
    [
      problemOf({}, undefined, { ...catalog, projects: { stock: project({ runs: {} }) } }),
      'backend',
      /^The images used on backend docker have not been checked yet/,
    ],
    [
      problemOf(onShop(), shop(['api'], { pack_backends: ['trial'] })),
      'backend',
      /^Backend docker cannot receive the supporting files/,
    ],
    [
      problemOf(onShop({ source: 'issue', issue: '7' }), shop(['api'])),
      'issue',
      /https:\/\/github\.com\/owner\/repository\/issues\/number/,
    ],
    [
      problemOf(
        onShop({ source: 'issue', issue: 'https://github.com/example/other/issues/7' }),
        shop(['api', 'web']),
      ),
      'issue',
      /Issues can be read from example\/shop-api, example\/shop-web\.$/,
    ],
    [
      problemOf(onShop({ source: 'issue', issue: issueUrl, target: 'web' }), shop(['api', 'web'])),
      'target',
      /^Repository web is not the repository of this Issue/,
    ],
    [problemOf(onShop({ mode: 'plan' }), shop(['api', 'web'])), 'target', /^Choose a repository/],
    [
      problemOf(onShop(), shop([]), { ...catalog, orchestrator: '' }),
      'mode',
      /no repository that can be used right now/,
    ],
    [problemOf({ paths: 'a\n'.repeat(65) }), 'paths', /64 editable paths/],
    [problemOf({ project: 'remote', source: 'issue', issue: '0' }), 'issue', /digits only/],
    [problemOf({}), 'request', /^Enter what you want/],
    [problemOf({ request: 'あ'.repeat(16001) }), 'request', /16,000 characters/],
    [problemOf({ title: '題'.repeat(181) }), 'title', /180 characters/],
    [problemOf({ request: '直す', mode: 'quick' }), 'criteria', /at least one acceptance criterion/],
    [problemOf({ request: '直す', criteria: '1\n2\n3\n4\n5\n6' }), 'criteria', /no more than 5/],
    [problemOf({ request: '直す', criteria: '同じ\n同じ' }), 'criteria', /no duplicates/],
  ];
  for (const [problem, field, told, data] of cases) {
    assert.ok(problem, String(told));
    assert.equal(problem.field, field, String(told));
    const ja = problem.message;
    assert.match(ja, japanese);
    const en = inEnglish(() => problem.message);
    assert.match(en, told);
    assertEnglish(en, data);
    assert.equal(problem.message, ja);
  }
});

test('種類の名前と説明は、値と順番を変えずに、引いた時の言語で読む', () => {
  for (const table of [modeLabels, modeNotes]) {
    const ja = Object.entries(table);
    const en = inEnglish(() => Object.entries(table));
    assert.deepEqual(
      en.map(([mode]) => mode),
      ja.map(([mode]) => mode),
    );
    for (const [, words] of en) assertEnglish(words);
    assert.deepEqual(Object.entries(table), ja);
  }
  const note = (change: Partial<Draft>, preview?: ProjectPreview) =>
    inEnglish(() => modeNote(planOf(change, preview)));
  assert.match(
    note(onShop(), shop(['api'])),
    /no code is fetched\. If .* choose “Development · approve the plan first” as the kind of task\..* approve the plan on this task\.$/,
  );
  assert.match(note(onShop(), shop([])), /No repository can be used for development right now\.$/);
  const reading = shop(['api', 'web'], { read_only: { web: limited } });
  assert.match(note(onShop({ target: 'web' }), reading), /Repository web is read-only right now/);
  for (const words of [note({ project: 'memo' }), note(onShop({ mode: 'research' }), shop(['api']))])
    assertEnglish(words);
});

test('送信先、範囲、PR の作成先の説明は、名前と件数と条件を変えずに英語で示す', () => {
  const note = (change: Partial<Draft>, preview?: ProjectPreview) =>
    inEnglish(() => draftNote(catalog, planOf(change, preview)));
  const drafting = note({ project: 'remote', mode: 'plan' });
  assert.match(
    drafting,
    /^If the code changes, .*automatically in example\/remote .*without waiting for you to approve.*merging that PR on GitHub/,
  );
  const pulled = shop(['api', 'web'], { pr_first: { api: 'example/shop-api' } });
  assert.match(
    note(onShop({ mode: 'plan', target: 'api' }), pulled),
    /^A draft PR .* in example\/shop-api once/,
  );
  assert.match(
    note(onShop({ mode: 'plan' }), pulled),
    /^The repository is not decided yet\. If it is one on GitHub \(api\), a draft PR is created automatically once/,
  );
  assert.equal(note(onShop({ mode: 'plan', target: 'web' }), pulled), '');
  assert.equal(note({ project: 'remote', mode: 'research' }), '');

  const simulated = (change: Partial<Draft>) => inEnglish(() => demoNote(planOf(change)));
  assert.match(
    simulated({ project: 'remote', backend: 'trial', mode: 'plan' }),
    /No draft PR is created automatically\.$/,
  );
  assert.match(simulated({ backend: 'trial', mode: 'research' }), /only the inventory sample\.$/);
  assert.equal(simulated({}), '');

  const recipients: Catalog['recipients'] = [{ provider: 'codex', auth: 'subscription' }];
  const receiving = (change: Partial<Draft>) =>
    inEnglish(() => sendNote({ ...catalog, recipients }, planOf(change)));
  assert.equal(receiving({}), 'AI requests go to Codex (OpenAI, subscription).');
  assert.match(
    receiving({ project: 'equipped' }),
    /^Except when demo responses are used: AI requests go to Codex/,
  );
  assert.equal(receiving({ mode: 'inspect' }), '');

  const scope = (change: Partial<Draft>, preview?: ProjectPreview) =>
    inEnglish(() => scopeNote(catalog, planOf(change, preview)));
  const direct = scope({ project: 'remote' });
  assert.match(direct, /\b8 files\b.*from GitHub.*fetched: src\. Editable paths: src\/a, src\/b\.$/);
  const registered = scope(onShop({ target: 'api' }), shop(['api'], {}, { allowed_paths: ['src', 'tests'] }));
  assert.match(registered, /repository api: the entire repository\. Editable paths: src, tests\.$/);
  const undecided = scope(onShop({ mode: 'plan' }), shop(['api', 'web']));
  for (const words of [drafting, direct, registered, undecided, scope({}), scope({ project: 'memo' })])
    assertEnglish(words);
});

test('選択肢は値と順番を変えずに、使えない、読むだけ、デモ応答、自動の区別を英語でも示す', () => {
  const both = (options: () => [string, string][]) => {
    const [ja, en] = [options(), inEnglish(options)];
    assert.deepEqual(
      en.map(([value]) => value),
      ja.map(([value]) => value),
    );
    return en;
  };
  const environments = (change: Partial<Draft>) =>
    both(() => environmentOptions(catalog, planOf({ project: 'equipped', ...change })));
  assert.deepEqual(environments({ environment: 'gone' }), [
    ['gone', 'gone (cannot be used right now)'],
    ['', 'Automatic selection'],
    ['node', 'node'],
    ['sample', 'sample (demo responses)'],
  ]);
  assert.deepEqual(
    both(() => environmentOptions(catalog, planOf({}))),
    [['', 'Not specified']],
  );

  const targets = (change: Partial<Draft>, preview: ProjectPreview) =>
    both(() => targetField(draft(onShop(change)), planOf(onShop(change), preview))?.options ?? []);
  const reading = shop(['api', 'web'], { read_only: { web: limited } });
  assert.deepEqual(targets({}, reading), [
    ['', 'No repository (no code is read)'],
    ['api', 'api'],
    ['web', 'web (read-only right now)'],
  ]);
  assert.deepEqual(targets({ mode: 'plan' }, shop(['api', 'web']))[0], ['', 'Choose one']);
  const issue = { source: 'issue', issue: issueUrl } as const;
  assert.deepEqual(targets(issue, shop(['api', 'web']))[0], ['', 'Match the Issue (api)']);
  assert.deepEqual(targets({ ...issue, issue: '' }, shop(['api', 'web']))[0], [
    '',
    'Match the repository of the Issue',
  ]);
  assert.equal(
    inEnglish(() => titleOfRef([], 'a@1')),
    'Referenced document',
  );
});

test('Git で登録したプロジェクトの変更点は、対象の名前、場所、パスを変えずに英語で示す', () => {
  const paths = (...source_paths: string[]) =>
    shop(['api'], { preview: source_paths.join() }, { source_paths });
  const plain = shop(['api']);
  const changed = shop(['api'], {
    preview: 'p2',
    url: 'https://git.example.com/shop.git',
    local: ['api'],
    pr_first: { api: 'example/shop-api' },
    recipients: [{ provider: 'claude', auth: 'api-key' }],
  });
  const cases: [before: ProjectPreview, after: ProjectPreview, told: RegExp[]][] = [
    [
      paths('a', 'b', 'c', 'd'),
      paths('a', 'b', 'c', 'e'),
      [
        /repository api .*Added to the readable paths: e\. Removed from the readable paths: d\. .*a, b, c, and 1 more .*editable paths .*same way/,
      ],
    ],
    [plain, shop(['api'], { read_only: { api: limited } }), [/api .*only for consultation and research$/]],
    [plain, shop(['api'], { faults: { api: fault } }), [/api can no longer be used$/]],
    [
      plain,
      changed,
      [
        /AI recipients .*Claude Code \(Anthropic, API key\)$/,
        /code of repository api .*local Git on the server$/,
        /repository api .*draft PR in example\/shop-api before you approve/,
        /Git location .*https:\/\/git\.example\.com\/shop\.git$/,
      ],
    ],
    [
      changed,
      plain,
      [
        /no AI recipients/,
        /code of repository api .*https:\/\/github\.com\/example\/shop-api$/,
        /no longer created automatically.*repository api$/,
        /Git location .*https:\/\/github\.com\/example\/shop$/,
      ],
    ],
    [plain, shop(['api'], { preview: 'p2' }), [/project definition changed$/]],
  ];
  for (const [before, after, told] of cases) {
    const ja = changesBetween(before, after);
    const en = inEnglish(() => changesBetween(before, after));
    // 言語が違っても、同じ数の変更点を同じ順で示す。
    assert.deepEqual([en.length, ja.length], [told.length, told.length]);
    for (const [index, words] of en.entries()) {
      assertEnglish(words);
      assert.match(words, told[index]);
    }
  }

  const place = inEnglish(() =>
    targetPlace(shop(['api'], { local: ['api'] }, { source_paths: ['src'] }), 'api'),
  );
  assertEnglish(place);
  assert.match(
    place,
    /^Local Git .*default branch.*: src \(not fetched directly .*https:\/\/github\.com\/example\/shop-api\)$/,
  );
});

test('設定に直接書いたプロジェクトの変更点も、止める条件を変えずに、比べた内容から今の言語で示す', () => {
  const shown = (change: Partial<CatalogProject>): Shown => {
    const found = shownOf({ ...catalog, projects: { stock: project(change) } }, 'stock');
    assert.ok(found);
    return found;
  };
  const before = shown({ preview: 'p1' });
  const after = shown({ preview: 'p2', source: 'github', github: 'example/stock', max_files: 8, backends: [] });
  const stopped = compare({ shown: before, changes: [], reading: '' }, after, true);
  const { compared } = stopped;
  assert.ok(compared);
  const updates = inEnglish(() => updatesBetween(...compared));
  const told = [
    /read from .*example\/stock on GitHub · main/,
    /example\/stock, .*not created automatically/,
    /limit .* 8 files$/,
    /no available backends/,
  ];
  assert.equal(updates.length, told.length);
  for (const [index, words] of updates.entries()) {
    assertEnglish(words);
    assert.match(words, told[index]);
  }
  assert.deepEqual(updatesBetween(...compared), stopped.changes);
  // 確かめた後と、変わっていないときは、英語でも止めない。
  setLanguage('en');
  assert.equal(compare(stopped, after, true), stopped);
  assert.deepEqual(updatesBetween(before, before, true), []);

  const registered = shownOf(catalog, 'stock', shop(['api']));
  assert.ok(registered);
  const moved = updatesBetween(before, registered, true);
  assert.equal(moved.length, 1);
  assert.match(moved[0], /Git \(https:\/\/github\.com\/example\/shop\)\. Check .*where changes are written/);
  const back = [before, shown({ source: 'notes' })].flatMap((now) => updatesBetween(registered, now, true));
  for (const words of [...moved, ...back]) assertEnglish(words);
});

const look = (change: Partial<ProjectLook> = {}): ProjectLook => ({
  loading: false,
  changes: [],
  reload: () => {},
  ...change,
});

/** 両方の言語で描画し、英語に残る日本語が、data に挙げた原文だけであることを確かめる。 */
function english(element: () => ReactElement, data: string[] = []): string {
  const ja = renderToStaticMarkup(element());
  const en = inEnglish(() => renderToStaticMarkup(element()));
  assertEnglish(en, data);
  for (const value of data) assert.ok(ja.includes(value), value);
  const roles = (html: string) => html.match(/ role="[^"]*"|<details|<button/g);
  assert.deepEqual(roles(en), roles(ja));
  return en;
}

test('プロジェクトの状態は、止める理由と次の操作を英語で示し、サーバーの理由は原文のまま示す', () => {
  const brief = (
    change: Partial<ProjectLook>,
    data: string[] = [],
    entry: RegisteredProject = {},
    unfit = '',
  ) =>
    english(
      () =>
        createElement(ProjectBrief, {
          entry,
          look: look(change),
          unfit,
          onChooseBackend: () => {},
          orchestrated: true,
        }),
      data,
    );
  assert.match(brief({}, [fault.message], { fault }), /role="alert".*This project cannot be used right now/);
  assert.match(brief({ loading: true }), /role="status".*You can keep typing/);
  assert.match(
    brief({ error: 'Offline.' }),
    /could not be checked.*Offline\..*What you wrote is kept.*Check again/,
  );
  assert.match(brief({ preview: shop([]) }), /This project defines no repository/);

  const warning = '要点です。詳しい説明です。';
  const stop = { message: '実装を始められません', reasons: ['team/a.rules を直してください'] };
  const preview = shop(['api', 'web'], {
    context_fault: { code: 'invalid', message: '規約の形式を確認してください' },
    faults: { api: fault },
    read_only: { web: limited },
    pack_backends: ['trial', 'edge'],
    stops: [stop],
    warnings: [warning],
  });
  const held = brief(
    { preview },
    [
      warning,
      '要点です',
      stop.message,
      ...stop.reasons,
      fault.message,
      limited.message,
      '規約の形式を確認してください',
    ],
    {},
    'docker',
  );
  for (const part of [
    'You cannot submit yet because the rules cannot be read',
    'Backend docker cannot accept any task, including consultation',
    'Backends that can receive them: trial, edge.',
    'Choose another backend',
    'Some tasks are not accepted right now',
    'Read the reasons',
    'Things to know before you submit: 1',
    'Read the full text (1)',
    'Repositories for consultation and research only: 1',
    'Repositories that cannot be used: 1',
  ])
    assert.ok(held.includes(part), part);
});

test('更新の知らせは、選び直す欄を英語の名前で示し、変更点と版の表示を保つ', () => {
  const changes = ['A', 'B', 'C', 'D'];
  const update = english(() =>
    createElement(ProjectUpdate, { look: look({ changes, preview: shop(['api']) }), lost: null }),
  );
  assert.match(update, /role="alert".*Other changes: 1.*Check the changes, then select “Submit task” again\./);
  assert.match(
    update,
    /Current versions: definition <code[^>]*>aaaaaaaa<\/code>\. You can read the updated rules in “Review the rules in use” below\./,
  );
  const lost = (change: Partial<Draft>) =>
    english(() => createElement(ProjectUpdate, { look: look({ changes }), lost: lostChoice(planOf(change)) }));
  assert.match(
    lost({ context: 'gone' }),
    /Choose a replacement for rules gone in “Rules” under “Run settings and editable paths”, then/,
  );
  assert.match(lost({ backend: 'gone' }), /Choose a replacement for backend gone in “Backend”, then/);
});

test('読み直し、引き継げない成果、登録がないときの案内も英語で読める', () => {
  const reread = (loading: boolean, failed: boolean) =>
    english(() => createElement(ProjectReread, { look: { loading, failed, reload: () => {} } }));
  assert.match(reread(true, false), /role="status".*You cannot submit until this is done/);
  assert.match(reread(false, true), /role="alert".*could not be checked.*Check again/);
  assert.match(
    english(() => createElement(MissingOrigin, { project: 'old-shop', onRelease: () => {} })),
    /Its project, old-shop, is not in the current settings.*What you wrote is kept/,
  );
  assert.match(
    english(() => createElement(NoProjects, { onCancel: () => {} })),
    /No projects are available for tasks.*Git URL.*>Back<\/button>/,
  );
});
