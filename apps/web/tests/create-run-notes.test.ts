import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { type RunChoice, type RunImage, runNotes, type RunPlan, runPlan } from '@/features/create/runs';
import { setLanguage } from '@/lib/locale';

afterEach(() => setLanguage('ja'));

const tagged = (name: string): RunImage => ({ name, tag: '1', preview: `${name}:1` });
const pinned = (name: string): RunImage => ({ ...tagged(name), digest: 'abcdef123456' });
const choiceOf = (environments: Record<string, RunImage>, base?: RunImage): RunChoice => ({
  preview: 'all',
  environments,
  ...(base && { base }),
});

interface Case {
  choice?: RunChoice;
  environment?: string;
  permitted?: string[];
  registered?: true;
}
const planOf = ({ choice, environment = '', permitted, registered }: Case): RunPlan =>
  runPlan(
    {
      backend: 'edge',
      environment,
      permitted: permitted ?? Object.keys(choice?.environments ?? {}),
      ...(registered && { registered }),
    },
    choice && { edge: choice },
    [],
  );
/** 同じ内容の、両方の言語の説明。 */
const notesOf = (value: Case): { ja: string; en: string } => {
  const run = planOf(value);
  const ja = runNotes(run);
  setLanguage('en');
  const en = runNotes(run);
  setLanguage('ja');
  assert.equal(ja.length, en.length);
  // 画面は文を key に使うので、同じ文を 2 度出さない。
  for (const notes of [ja, en]) assert.equal(new Set(notes).size, notes.length);
  assert.doesNotMatch(en.join(' '), /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
  return { ja: ja.join(' '), en: en.join(' ') };
};

const fixed = { ja: /内容まで固定しています/, en: /pin the exact image content/ };
const unknownBase = {
  ja: /基本のイメージの内容は、設定からは確認できません/,
  en: /base image .*cannot be identified from the settings/,
};
const refusal = {
  ja: /候補が複数残ると.*断られることがあります/,
  en: /several candidates.*may refuse the task/,
};
const tagOnly = { ja: /取得元や中身が替わっても分かりません/, en: /source or content.*goes unnoticed/ };

const two = { node: pinned('node'), python: pinned('python') };

test('候補をすべて固定していても、基本のイメージが分からなければ、固定済みと言わない', () => {
  for (const registered of [undefined, true] as const) {
    const notes = notesOf({ choice: choiceOf(two), registered });
    for (const language of ['ja', 'en'] as const) {
      assert.doesNotMatch(notes[language], fixed[language]);
      assert.match(notes[language], unknownBase[language]);
      // 受付を断るのは、Git で登録したプロジェクトだけ。
      assert.equal(refusal[language].test(notes[language]), registered === true);
    }
  }
});

test('動き得るイメージがすべて固定されているときだけ、固定済みと示す', () => {
  const cases: [Case, boolean][] = [
    [{ choice: choiceOf(two, pinned('base')) }, true],
    [{ choice: choiceOf(two, tagged('base')) }, false],
    // 候補が 1 件か、名前で指定したときは、選ぶ工程がないので、基本のイメージは関わらない。
    [{ choice: choiceOf({ node: pinned('node') }), registered: true }, true],
    [{ choice: choiceOf(two), environment: 'node', registered: true }, true],
    [{ choice: choiceOf({}, pinned('base')) }, true],
    [{ choice: choiceOf({}) }, false],
  ];
  for (const [value, expected] of cases) {
    const notes = notesOf(value);
    for (const language of ['ja', 'en'] as const)
      assert.equal(fixed[language].test(notes[language]), expected, notes[language]);
  }
});

test('この実行先で使えない作業環境は、候補の数にも、選ぶ工程の有無にも数えない', () => {
  const { ja, en } = notesOf({
    choice: choiceOf({ node: pinned('node') }),
    permitted: ['node', 'python'],
    registered: true,
  });
  assert.match(ja, /候補は 1 件（node: node:1/);
  assert.match(en, /one candidate \(node: node:1/);
  assert.doesNotMatch(ja, refusal.ja);
  assert.doesNotMatch(en, refusal.en);
});

test('候補が多ければ 3 件まで並べ、合うものがなければ断ることを添える', () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  const environments = Object.fromEntries(names.map((name) => [name, pinned(name)]));
  const { ja, en } = notesOf({ choice: choiceOf(environments, pinned('base')) });
  assert.match(ja, /候補 5 件（a: .*、b: .*、c: .* ほか 2 件）.*合うものがなければ受付を断ります/);
  assert.match(
    en,
    /One of 5 candidates \(a: .*, b: .*, c: .*, and 2 more\).*If none does, the task is refused/,
  );
});

test('digest のないイメージがあるときだけ、名前とタグでは分からない変更を 1 度だけ知らせる', () => {
  const cases: [Case, number][] = [
    [{ choice: choiceOf({ node: tagged('node'), python: tagged('python') }, tagged('base')) }, 1],
    [{ choice: choiceOf({ node: tagged('node') }), environment: 'node' }, 1],
    [{ choice: choiceOf(two, pinned('base')) }, 0],
    // 指定していない候補のイメージは、この依頼では使わない。
    [{ choice: choiceOf({ node: pinned('node'), python: tagged('python') }), environment: 'node' }, 0],
  ];
  for (const [value, count] of cases) {
    const notes = notesOf(value);
    for (const language of ['ja', 'en'] as const)
      assert.equal(notes[language].split(tagOnly[language]).length - 1, count, notes[language]);
  }
});

test('固定済みのイメージと混ざるときだけ、注意が digest のないものを指すと添える', () => {
  const about = { ja: /digest のないイメージは、/, en: /For images without a digest,/ };
  const loose = { node: tagged('node'), python: tagged('python') };
  const cases: [Case, boolean][] = [
    [{ choice: choiceOf(two, tagged('base')) }, true],
    [{ choice: choiceOf({ ...two, node: tagged('node') }) }, true],
    [{ choice: choiceOf(loose, tagged('base')) }, false],
    [{ choice: choiceOf({ ...two, node: tagged('node') }), environment: 'node' }, false],
  ];
  for (const [value, expected] of cases) {
    const notes = notesOf(value);
    for (const language of ['ja', 'en'] as const) {
      assert.match(notes[language], tagOnly[language]);
      assert.equal(about[language].test(notes[language]), expected, notes[language]);
    }
  }
});

test('作業環境を指定しても、受付や検証の合格を約束しない', () => {
  const { ja, en } = notesOf({ choice: choiceOf(two, pinned('base')), environment: 'node' });
  assert.match(
    ja,
    /だけを使います。コードに合わなければ受け付けません。合っても、検証に合格するとは限りません/,
  );
  assert.match(
    en,
    /Only the .* is used\. If it does not suit the code, the task is refused\. Checks can still fail/,
  );
});

test('指定した作業環境の内容が固定されていなくても、狭い画面で読み切れる長さに収める', () => {
  const { ja, en } = notesOf({ choice: choiceOf({ ...two, node: tagged('node') }), environment: 'node' });
  assert.match(ja, /実際の内容は受付後に固定します/);
  assert.match(en, /exact content is fixed after the task is accepted/);
  // 幅 320 で 6 行ほど。
  assert.ok(ja.length <= 120, ja);
  assert.ok(en.length <= 240, en);
});

test('内容を返さない前の版のサーバーでは、分からないことだけを示す', () => {
  const { ja, en } = notesOf({ permitted: ['node', 'python'], registered: true });
  assert.match(ja, /候補 2 件（node、python）.*このサーバーからは確認できません/);
  assert.match(en, /2 candidates \(node, python\).*does not report which images are used/);
  for (const [language, text] of [['ja', ja] as const, ['en', en] as const]) {
    assert.doesNotMatch(text, fixed[language]);
    assert.doesNotMatch(text, refusal[language]);
    assert.doesNotMatch(text, tagOnly[language]);
  }
});
