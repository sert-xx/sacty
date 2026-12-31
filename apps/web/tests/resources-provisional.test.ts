import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLanguage } from '@/lib/locale';
import type { Journal, Recollection } from '@/lib/types';
import { recordFacts } from '../src/features/resources/model';

const commit = 'a'.repeat(40);
const entry: Recollection = { ref: 'request', kind: 'request', title: '出庫', text: '在庫を直す' };
const journal: Journal = {
  id: 'task-a',
  project: 'stock',
  base: 'base',
  revision: 1,
  context: 'shared',
  context_digest: 'digest',
  context_versions: [{ name: 'team', ref: 'refs/heads/main', commit, digest: 'd' }],
  backend: 'docker',
  environment: 'web',
  entries: [entry],
};

const facts = (rest: Partial<Journal> = {}) => recordFacts({ ...journal, ...rest }, entry);

function inEnglish<T>(work: () => T): T {
  setLanguage('en');
  try {
    return work();
  } finally {
    setLanguage('ja');
  }
}

test('選ぶ前の記録では、先頭の候補を未選択、その規約を仮と示し、値は変えない', () => {
  const provisional: Journal['provisional'] = ['environment', 'context'];
  assert.deepEqual(facts({ provisional }), [
    ['基準版', 'base'],
    ['実行先', 'docker'],
    ['作業環境', '未選択（仮の候補: web）'],
    ['仮の規約', 'shared · digest'],
    ['仮の規約の層 team', commit],
  ]);
  assert.deepEqual(
    inEnglish(() => facts({ provisional })),
    [
      ['Base version', 'base'],
      ['Backend', 'docker'],
      ['Environment', 'Not selected (provisional candidate: web)'],
      ['Provisional rules', 'shared · digest'],
      ['Provisional rule layer team', commit],
    ],
  );
});

test('環境だけが仮なら、受付時に固定した規約を仮と示さない', () => {
  const rows = new Map(facts({ provisional: ['environment'] }));
  assert.equal(rows.get('作業環境'), '未選択（仮の候補: web）');
  assert.equal(rows.get('規約'), 'shared · digest');
  assert.equal(rows.get('規約の層 team'), commit);
});

test('候補の名前がなくても、未選択と分かる', () => {
  const nameless = { environment: undefined, provisional: ['environment'] } satisfies Partial<Journal>;
  assert.equal(new Map(facts(nameless)).get('作業環境'), '未選択');
  assert.equal(new Map(inEnglish(() => facts(nameless))).get('Environment'), 'Not selected');
});

test('決まった後と、以前のサーバーの記録は、これまでと同じに示す', () => {
  const settled = [
    ['基準版', 'base'],
    ['実行先', 'docker · web'],
    ['規約', 'shared · digest'],
    ['規約の層 team', commit],
  ];
  assert.deepEqual(facts(), settled);
  assert.deepEqual(facts({ provisional: [] }), settled);
});
