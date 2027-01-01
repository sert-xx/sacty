// 自動選択で候補が複数あるとき、AI が選ぶ工程のある依頼だけに、その工程のイメージを示すこと。
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blank, check, type Draft, settle, toInput } from '@/features/create/draft';
import { RunFields } from '@/features/create/run-fields';
import type { RunChoice, RunImage } from '@/features/create/runs';
import { setLanguage } from '@/lib/locale';
import type { Catalog, ProjectPreview, TaskMode } from '@/lib/types';

afterEach(() => setLanguage('ja'));

const languages = ['ja', 'en'] as const;
type Words = Record<(typeof languages)[number], RegExp>;

const tagged = (name: string): RunImage => ({ name, tag: '1', preview: `${name}:1` });
const pinned = (name: string): RunImage => ({ ...tagged(name), digest: 'abcdef123456' });
const two = { node: pinned('node'), python: pinned('python') };
const choiceOf = (environments: Record<string, RunImage>, base?: RunImage): RunChoice => ({
  preview: 'all',
  environments,
  ...(base && { base }),
});
/** 固定していない基本のイメージと、設定から分からない基本のイメージ。 */
const bases = [tagged('base'), undefined];

const catalogOf = (choice: RunChoice, orchestrator: string): Catalog => ({
  projects: {
    stock: {
      preview: 'p1',
      environments: Object.keys(choice.environments ?? {}),
      runs: { docker: choice },
      pages: [],
      source: '',
      branch: 'main',
      github: 'example/stock',
      contexts: ['base'],
      backends: ['docker'],
      source_paths: [],
      allowed_paths: [],
      max_files: 0,
      max_lines: 0,
    },
  },
  registered: { shop: { url: 'https://github.com/example/shop' } },
  backends: { docker: { kind: 'docker', demo: false } },
  context: 'base',
  backend: 'docker',
  concurrency: 1,
  max_reworks: 1,
  orchestrator,
  manage: false,
  git_profiles: [],
});
const previewOf = (choice: RunChoice): ProjectPreview => ({
  url: 'https://github.com/example/shop',
  commit: 'a'.repeat(40),
  digest: 'd',
  preview: 'p1',
  definition: {
    name: '店舗',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: { api: { repository: 'https://github.com/example/shop-api' } },
  },
  environments: { api: Object.keys(choice.environments ?? {}) },
  runs: { docker: choiceOf({}, tagged('talk')) },
  target_runs: { api: { docker: choice } },
});

interface Case {
  mode: TaskMode;
  choice: RunChoice;
  registered?: boolean;
  orchestrator?: string;
  environment?: string;
}
/** 依頼欄の説明を両方の言語で描き、送る前の点検と送る内容も返す。 */
function look({ mode, choice, registered = false, orchestrator = 'lead', environment = '' }: Case) {
  const catalog = catalogOf(choice, orchestrator);
  const preview = registered ? previewOf(choice) : undefined;
  const draft: Draft = {
    ...blank(),
    project: registered ? 'shop' : 'stock',
    target: registered ? 'api' : '',
    mode,
    request: '確かめる',
    criteria: '結果が分かる',
    environment,
  };
  const plan = settle(catalog, draft, undefined, preview);
  assert.equal(plan.mode, mode);
  const render = (language: (typeof languages)[number]): string => {
    setLanguage(language);
    return renderToStaticMarkup(
      createElement(RunFields, {
        catalog,
        draft,
        plan,
        preview,
        pending: false,
        mark: (name) => ({ id: name, name, invalid: false, describedBy: undefined }),
        noteId: 'run',
        onChange: () => {},
      }),
    );
  };
  const html = { en: render('en'), ja: render('ja') };
  return { html, problem: check(draft, plan), sent: toInput(catalog, draft, plan) };
}

const candidates: Words = {
  ja: /候補 2 件（node: node:1.*python: python:1.*コードとの適合を調べて.*合うものがなければ受付を断ります/,
  en: /One of 2 candidates \(node: node:1.*python: python:1.*suits the code.*If none does, the task is refused/,
};
const byOrder: Words = {
  ja: /AI による選択は行いません.*先に登録されたものを使います/,
  en: /AI does not choose among them.*registered first among them is used/,
};
/** 基本のイメージと、それが分からないために断られるという案内。 */
const choosing: Words = {
  ja: /基本のイメージ|選ぶ工程|断られることがあります/,
  en: /base image|step that chooses|may refuse the task/i,
};
const fixed: Words = { ja: /内容まで固定しています/, en: /pin the exact image content/ };

test('点検と事前確認の自動選択では、基本のイメージに触れず、調べて決まらなければ登録の順に従うことを示す', () => {
  for (const mode of ['inspect', 'prepare'] as const)
    for (const registered of [false, true])
      for (const base of bases) {
        const { html, problem, sent } = look({ mode, registered, choice: choiceOf(two, base) });
        for (const language of languages) {
          assert.match(html[language], candidates[language]);
          assert.match(html[language], byOrder[language]);
          assert.doesNotMatch(html[language], choosing[language]);
          // 動き得るのは候補だけなので、候補をすべて固定していれば固定済みと言える。
          assert.match(html[language], fixed[language]);
        }
        // 説明を変えても、止める条件と、見せたものの確認値は変えない。
        assert.equal(problem, null);
        assert.deepEqual([sent.environment, sent.run], [undefined, 'all']);
      }
});

test('統括のない構成では、開発でも、AI が選ぶ工程があるとは説明しない', () => {
  for (const mode of ['auto', 'plan', 'quick'] as const)
    for (const registered of [false, true])
      for (const base of bases) {
        const { html } = look({ mode, registered, orchestrator: '', choice: choiceOf(two, base) });
        for (const language of languages) {
          assert.match(html[language], byOrder[language]);
          assert.doesNotMatch(html[language], choosing[language]);
        }
      }
});

test('AI が選び得る依頼では、選ぶ工程のイメージと、断られ得ることを今までどおり示す', () => {
  const cases: [TaskMode, boolean][] = [
    ['ask', false],
    ['plan', false],
    ['plan', true],
    ['quick', true],
  ];
  for (const [mode, registered] of cases)
    for (const base of bases) {
      const { html } = look({ mode, registered, choice: choiceOf(two, base) });
      assert.match(
        html.ja,
        base ? /基本のイメージ base:1 で動くことがあります/ : /基本のイメージの内容は、設定からは/,
      );
      assert.match(html.en, base ? /may run in the base image base:1/ : /base image .*cannot be identified/);
      assert.equal(/断られることがあります/.test(html.ja), registered && !base);
      assert.equal(/may refuse the task/.test(html.en), registered && !base);
      for (const language of languages) {
        assert.doesNotMatch(html[language], byOrder[language]);
        assert.doesNotMatch(html[language], fixed[language]);
      }
    }
});

test('点検でも、候補が 1 件のときと名前で指定したときは、登録の順の話をしない', () => {
  const single = look({ mode: 'inspect', choice: choiceOf({ node: pinned('node') }) }).html;
  assert.match(single.ja, /候補は 1 件（node: node:1.*コードに合わなければ受付を断ります/);
  assert.match(single.en, /one candidate \(node: node:1.*the task is refused/);
  const named = look({ mode: 'inspect', choice: choiceOf(two), environment: 'python' });
  // 合わないときに替わるのではなく断られることと、ほかの候補を使わないことが分かる。
  assert.match(named.html.ja, /指定した作業環境だけを使います。コードに合わなければ受け付けません/);
  assert.match(
    named.html.en,
    /Only the environment you chose is used\. If it does not suit.*the task is refused/,
  );
  for (const language of languages) assert.doesNotMatch(named.html[language], candidates[language]);
  assert.deepEqual([named.sent.environment, named.sent.run], ['python', 'python:1']);
  for (const html of [single, named.html])
    for (const language of languages) {
      assert.doesNotMatch(html[language], byOrder[language]);
      assert.doesNotMatch(html[language], choosing[language]);
    }
});

test('点検でも、固定していない候補があれば、受付後に内容を固定することを示す', () => {
  const { html } = look({
    mode: 'inspect',
    choice: choiceOf({ node: pinned('node'), python: tagged('python') }, pinned('base')),
  });
  assert.match(html.ja, /digest のないイメージは、.*実際の内容は受付後に固定します/);
  assert.match(html.en, /For images without a digest,.*exact content is fixed after the task is accepted/);
  for (const language of languages) assert.doesNotMatch(html[language], fixed[language]);
});
