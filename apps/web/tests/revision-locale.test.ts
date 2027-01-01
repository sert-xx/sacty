import assert from 'node:assert/strict';
import test from 'node:test';
import { exchangeFacts, followUpFacts, revisedText } from '@/features/detail/model';
import { setLanguage } from '@/lib/locale';
import type { Detail, Task } from '@/lib/types';

/** 和文の文字と、全角の空白、句読点、括弧。 */
const japanese = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

function inEnglish<T>(run: () => T): T {
  setLanguage('en');
  try {
    return run();
  } finally {
    setLanguage('ja');
  }
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: '0123456789abcdef',
    revision: 8,
    state: 'ready',
    stage: 'decide',
    input: {
      project: 'sample',
      title: 'Fix the stock display',
      request: 'Show stock per shelf',
      mode: 'quick',
      context: 'shared',
      backend: 'local',
      lenses: [],
    },
    created: 0,
    updated: 0,
    base: 'a'.repeat(40),
    branch: 'main',
    demo: false,
    excluded: 0,
    agent_names: { implement: 'writer', observe: 'observer', decide: 'judge' },
    context_digest: 'c'.repeat(64),
    reworks: 0,
    max_reworks: 2,
    retries: 0,
    runs: 1,
    usage: { input_tokens: 0, output_tokens: 0 },
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
    ...overrides,
  };
}

type Revised = NonNullable<Detail['revised']>;

const event = (revision: number, detail: string) => ({ revision, at: 0, kind: 'revise', detail });

/** 総合判断のある依頼で、修正の指示と一緒に残る控え。名前の番号は、指示を送る前の版。 */
const direction = (revision: number, answer: string) => ({
  [`direction-${String(revision - 1).padStart(8, '0')}`]: { question: '修正の依頼', answer, revision },
});

const latestOf = (detail: string, overrides: Partial<Task>, revision = 5) => {
  const exchange = { asked: event(revision, detail) };
  const view: Detail = {
    task: task(overrides),
    history: [],
    actions: [],
    decision: { verdict: 'pending' },
    exchange,
  };
  const facts = () => new Map(followUpFacts(view));
  return {
    ja: facts().get('最新の指摘'),
    en: inEnglish(() => facts().get('Latest change request')),
  };
};

test('修正依頼からの変化は、件数、検証の時期、注意を落とさず英語で示す', () => {
  const summary = 'サーバーの文';
  const cases: [revised: Omit<Revised, 'summary'>, expected: string][] = [
    [
      { facts: { revision: 5, comparison: 'different', checks: 'renewed' }, changed: ['a.ts'] },
      'Compared with the version at change request r5: 1 file changed, 0 files no longer in the diff. Verification ran after the request.',
    ],
    [
      {
        facts: { revision: 5, comparison: 'different', restored: 3, checks: 'none' },
        changed: ['a.ts', 'b.ts'],
        dropped: ['c.ts'],
      },
      'Compared with the version at change request r5: 2 files changed, 1 file no longer in the diff. The content is back to that of the version at an earlier change request (r3). Check that the issue raised then does not remain. There are no verification results for the current version.',
    ],
    [
      { facts: { revision: 5, comparison: 'same', checks: 'kept' } },
      'The content is the same as in the version at change request r5. Verification was not repeated, so the results are from before the request.',
    ],
    [
      { facts: { revision: 5, comparison: 'unknown' } },
      'The version at change request r5 could not be confirmed, so the changes since then are unknown. Review the full diff.',
    ],
  ];
  for (const [revised, expected] of cases) {
    assert.equal(revisedText({ summary, ...revised }), summary);
    const shown = inEnglish(() => revisedText({ summary, ...revised }));
    assert.equal(shown, expected);
    assert.doesNotMatch(shown, japanese);
  }
});

test('項目を返さない以前のサーバーと、知らない値では、サーバーの文をそのまま示す', () => {
  const summary = '修正依頼（r5）時の版と同じ内容です。';
  const facts = { revision: 5, comparison: 'same', checks: 'none' };
  inEnglish(() => {
    assert.equal(revisedText({ summary, changed: ['a.ts'] }), summary);
    for (const later of [{ comparison: 'partial' }, { comparison: 'constructor' }, { checks: 'skipped' }])
      assert.equal(revisedText({ summary, facts: { ...facts, ...later } as Revised['facts'] }), summary);
  });
});

test('控えと完全に一致した指摘だけ、サーバーの見出しを外し、人の言葉は変えずに示す', () => {
  // 人の文に、見出しと同じ言葉や修正先のような形があっても、削らない。
  for (const words of [
    'Please also explain the limit.',
    '修正を依頼しました。単位も表示する',
    '修正先　src/a.ts。\n土曜は除く',
  ]) {
    const shown = latestOf(`修正を依頼しました。${words}`, { answers: direction(5, words) });
    assert.deepEqual(shown, { ja: `r5　${words}`, en: `r5 · ${words}` });
  }

  // 同じ文を続けて送ると控えは増えないので、前の控えと照合する。
  const again = latestOf('修正を依頼しました。Go on.', { answers: direction(5, 'Go on.') }, 7);
  assert.equal(again.en, 'r7 · Go on.');
});

test('修正先を絞った指摘では、修正先を落とさず、人の指示と分けて示す', () => {
  const shown = latestOf('修正を依頼しました。修正先　src/a.ts、src/b.ts。Show the unit.', {
    answers: direction(5, 'Show the unit.'),
    revision_paths: ['src/a.ts', 'src/b.ts'],
  });
  assert.deepEqual(shown, {
    ja: 'r5　修正先　src/a.ts、src/b.ts　Show the unit.',
    en: 'r5 · Files to change: src/a.ts, src/b.ts · Show the unit.',
  });
});

test('控えで確かめられない記録は分けず、保存した文のまま示す', () => {
  const saved = '修正を依頼しました。修正先　src/a.ts。A. Go on.';
  const unknown: Partial<Task>[] = [
    {},
    // 控えが記録の末尾とだけ一致しても、残りを修正先とは見なさない。
    { answers: direction(5, 'Go on.'), revision_paths: ['src/a.ts'] },
    { answers: direction(5, 'A. Go on.'), revision_paths: ['src/b.ts'] },
    // 指示の控えではない回答とは照合しない。
    {
      answers: { 'decision-00000004': { question: '', answer: '修正先　src/a.ts。A. Go on.', revision: 5 } },
    },
  ];
  for (const overrides of unknown)
    assert.deepEqual(latestOf(saved, overrides), { ja: `r5　${saved}`, en: `r5 · Saved record: ${saved}` });

  // 見出しだけの記録は、控えがあっても、その指示として示さない。
  const bare = latestOf('修正を依頼しました', { answers: direction(5, 'Go on.') });
  assert.deepEqual(bare, { ja: 'r5　修正を依頼しました', en: 'r5 · Saved record: 修正を依頼しました' });

  // サーバーの見出しがない以前の記録には、何も足さない。
  assert.equal(latestOf('残数が空欄です', {}).en, 'r5 · 残数が空欄です');

  // 画面の英語と同じ文でも、サーバーの見出しとは見なさない。
  const english = 'Changes requested. Files to change: src/a.ts. Go on.';
  const alike = latestOf(english, { answers: direction(5, 'Go on.'), revision_paths: ['src/a.ts'] });
  assert.deepEqual(alike, { ja: `r5　${english}`, en: `r5 · ${english}` });
});

test('起点の指摘も同じ規則で分け、依頼の記録を渡さない呼び出しでは原文を保つ', () => {
  const exchange = {
    origin: event(3, '修正を依頼しました。Exclude Saturdays.'),
    asked: event(5, '修正を依頼しました。Go on.'),
  };
  const answers = { ...direction(3, 'Exclude Saturdays.'), ...direction(5, 'Go on.') };
  const before = structuredClone(exchange);
  inEnglish(() => {
    const facts = new Map(exchangeFacts(exchange, '', false, task({ answers })));
    assert.equal(facts.get('Original change request'), 'r3 · Exclude Saturdays.');
    assert.equal(facts.get('Latest change request'), 'r5 · Go on.');
  });
  assert.equal(new Map(exchangeFacts(exchange, '')).get('最新の指摘'), `r5　${exchange.asked.detail}`);
  assert.deepEqual(exchange, before);
});
