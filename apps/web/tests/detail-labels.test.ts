import assert from 'node:assert/strict';
import test from 'node:test';
import * as labels from '@/features/detail/labels';
import { setLanguage } from '@/lib/locale';
import { lookup } from '@/lib/lookup';

const { ADVICE, EVENTS, LENSES, nameOf, PULL_REVIEWS, PULL_STATES, STAGES, STATES, VERDICTS } = labels;

type Entry = string | { label: string; tone: string };
type Table = Readonly<Record<string, Entry>>;

/** 公開しているすべての表。表を増やしたときも、ここには書き足さずに調べられる。 */
const tables = Object.entries<unknown>(labels).filter(
  (entry): entry is [string, Table] => typeof entry[1] === 'object' && !Array.isArray(entry[1]),
);

const shown = (entry: Entry): string => (typeof entry === 'string' ? entry : entry.label);
const shownAll = (table: Table): string[] => Object.values(table).map(shown);
const tones = (table: Table) =>
  Object.entries(table).map(([key, entry]) => [key, typeof entry === 'string' ? '' : entry.tone]);

function inEnglish<T>(run: () => T): T {
  setLanguage('en');
  try {
    return run();
  } finally {
    setLanguage('ja');
  }
}

test('表や行を取り出した後に言語を替えても、その時の言語の名前になる', () => {
  const { running } = STATES;
  const held = lookup(PULL_STATES, 'open');
  const read = () => [running.label, held?.label, nameOf(STAGES, 'verify'), Object.entries(LENSES)[0]?.[1]];
  const japanese = ['進行中', 'PR の確認待ち', '検証', '受け入れ条件'];
  assert.deepEqual(read(), japanese);
  assert.deepEqual(inEnglish(read), [
    'In progress',
    'Awaiting PR review',
    'Verification',
    'Acceptance criteria',
  ]);
  assert.deepEqual(read(), japanese);
});

test('知らない値は、どちらの言語でも元の値か呼び出し側の文のまま示す', () => {
  const read = () => [
    nameOf(EVENTS, 'future', 'future'),
    nameOf(EVENTS, 'constructor', '-'),
    nameOf(EVENTS, undefined),
  ];
  assert.deepEqual(read(), ['future', '-', '']);
  assert.deepEqual(inEnglish(read), ['future', '-', '']);
});

test('英語にしても、値の種類と色分けは変わらず、日本語が残らない', () => {
  assert.ok(tables.length > 20);
  for (const [name, table] of tables) {
    assert.deepEqual(
      inEnglish(() => tones(table)),
      tones(table),
      name,
    );
    for (const label of inEnglish(() => shownAll(table))) {
      assert.ok(label.trim(), name);
      assert.doesNotMatch(label, /[\u3000-\u9fff\uff00-\uffef]/, name);
    }
  }
});

// 画面は CI の名前を比べて、状況が変わったかも示す。違う状態が同じ名前になると、変化を見落とす。
test('日本語で見分けられる状態は、英語でも見分けられる', () => {
  for (const [name, table] of tables) {
    const japanese = shownAll(table);
    const english = inEnglish(() => shownAll(table));
    const pairs = new Set(japanese.map((label, index) => `${label}\n${english[index]}`));
    assert.equal(new Set(japanese).size, pairs.size, name);
    assert.equal(new Set(english).size, pairs.size, name);
  }
});

test('英語でも、助言を合格に、レビューの結果を承認に、確認が要る問題を済んだことに見せない', () => {
  inEnglish(() => {
    assert.notEqual(ADVICE.pass, VERDICTS.pass);
    for (const label of shownAll(PULL_REVIEWS)) assert.doesNotMatch(label, /approv|passed/i);
    for (const code of [
      'auth',
      'backend',
      'check_start',
      'environment',
      'invalid_output',
      'lost',
      'reference',
      'request',
      'scope',
      'snapshot',
    ])
      assert.match(nameOf(EVENTS, code), / needs? checking$/, code);
  });
});
