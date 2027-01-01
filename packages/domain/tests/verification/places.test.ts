import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ToolNeed } from '@sacty/contracts/job';

import {
  conflictingPlaces,
  listConflicts,
  type PlaceConflict,
  placeNotes,
  versionNotes,
} from '../../src/verification.js';
import { candidate } from './support.js';

const node = (version: string, source: string): ToolNeed => ({ tool: 'node', version, source });
const older = node('>=20.11 <21', 'apps/a/package.json');
const newer = node('>=22.12', 'apps/b/package.json');
const conflict = 'node >=20.11 <21（apps/a/package.json）に対して登録は 22.14.0';

function compare(
  paths: string[],
  needs: ToolNeed[] = [older, newer],
  tools: Record<string, string> = { nodejs: '22.14.0' },
): PlaceConflict[] {
  const survey = { commit: 'b0', files: 1, bytes: 1, tests: 0, needs };
  const environment = { name: 'recent', image: 'worker', reason: '依頼時の指定', survey };
  return conflictingPlaces(
    { candidate: candidate('v1', { paths }), environment },
    { environment: { image: 'worker', tools } },
  );
}

test('a change outside the places that the environment suits is reported with its versions', () => {
  const only = [{ tool: 'node', paths: ['apps/a/page.js'], conflict, edited: false }];
  assert.deepEqual(compare(['apps/a/page.js', 'apps/b/page.js']), only);
  assert.deepEqual(compare(['apps/a/page.js']), only);

  const [note, ...others] = placeNotes('recent', compare(['apps/a/page.js', 'apps/a/list.js']));
  assert.equal(others.length, 0);
  const facts = `apps/a/page.js ほか 1 件: ${conflict}。`;
  assert.ok(note.includes(`環境 recent に登録した版が合いません。${facts}`), note);
  assert.match(note, /必要な版での動作は未確認/);
});

test('nothing is said unless a listed version is known not to fit the changed files', () => {
  const cases: [name: string, conflicts: PlaceConflict[]][] = [
    ['another place', compare(['apps/b/page.js'])],
    ['a similar name', compare(['apps/ab/page.js', 'docs/a.md'])],
    ['both suit', compare(['apps/a/page.js', 'apps/b/page.js'], [node('>=20', older.source), newer])],
    ['a newer line', compare(['apps/a/page.js'], [node('20', 'apps/a/.nvmrc')])],
    ['unknown version', compare(['apps/a/page.js'], [older], { node: '' })],
    ['another tool', compare(['apps/a/page.js'], [older], { go: '1.26' })],
    ['no version stated', compare(['apps/a/page.js'], [{ tool: 'node', source: older.source }])],
    [
      'browser tool',
      compare(['apps/a/page.js'], [{ tool: 'playwright', version: '1.61.0', source: older.source }], {
        playwright: '1.50.0',
      }),
    ],
    // Their versions belong to no directory, not even to the root.
    [
      'alternatives of a check',
      compare(['apps/a/page.js'], [node('18 || 20.1.x', '検証 1、2、apps/a/.nvmrc ほか 1 件')], {
        node: '16.0.0',
      }),
    ],
    ['the CI', compare(['.github/workflows/ci.yml'], [node('<20', '.github/workflows/ci.yml')])],
  ];
  for (const [name, conflicts] of cases) assert.deepEqual(conflicts, [], name);
  assert.deepEqual(conflictingPlaces({}, {}), []);
  assert.deepEqual(conflictingPlaces({ candidate: candidate('v1', { paths: ['a'] }) }, {}), []);
  assert.deepEqual(placeNotes('recent', []), []);

  // Without a list, the environment is only unconfirmed, which the task already says.
  const survey = { commit: 'b0', files: 1, bytes: 1, tests: 0, needs: [older] };
  const environment = { name: 'recent', image: 'worker', reason: '', survey };
  const changed = candidate('v1', { paths: ['apps/a/page.js'] });
  const unlisted = { environment: { image: 'worker' } };
  assert.deepEqual(conflictingPlaces({ candidate: changed, environment }, unlisted), []);
});

test('the nearest definition of each tool applies', () => {
  const root = node('<20', 'package.json');
  const python: ToolNeed = { tool: 'python', version: '>=3.13', source: 'pyproject.toml' };
  const changed = ['apps/b/page.js', 'tools/run.js'];
  assert.deepEqual(
    compare(changed, [root, newer, python], { node: '22.14.0', python: '3.12' }).map(({ paths }) => paths),
    [['tools/run.js'], changed],
  );
  // The remark of the survey is no part of the path, but the name of a directory can look like one.
  const enforced = { tool: 'java', version: '>=21 <22', source: '資料、案/pom.xml、ビルドの実行を許す範囲' };
  const java = compare(['資料、案/src/App.java', 'App.java'], [enforced], { java: '25' });
  assert.deepEqual(java[0]?.paths, ['資料、案/src/App.java']);
});

test('a version whose file has changed too is not called a conflict', () => {
  const conflicts = compare(['apps/a/page.js', 'apps/a/package.json']);
  assert.deepEqual(
    conflicts.map(({ edited }) => edited),
    [true],
  );
  const [note, ...others] = placeNotes('recent', conflicts);
  assert.equal(others.length, 0);
  assert.match(note, /照合していません。変更前の定義では、apps\/a\/page\.js ほか 1 件: node >=20\.11 <21/);
  assert.doesNotMatch(note, /合いません/);

  // Another file beside it can state the version that applies now.
  const pinned = node('22', 'apps/a/.nvmrc');
  const [beside] = compare(['apps/a/.nvmrc'], [older, pinned]);
  assert.deepEqual([beside.conflict, beside.edited], [conflict, true]);
});

/** What is said if the change replaces the definitions of the base. */
function notesFor(before: ToolNeed[], after: ToolNeed[], tools?: Record<string, string>): string[] {
  const survey = { commit: 'b0', files: 1, bytes: 1, tests: 0, needs: before };
  const environment = { name: 'chosen', image: 'worker', reason: '', survey };
  return versionNotes({ environment }, { environment: { image: 'worker', tools } }, after);
}

const python = (version: string): ToolNeed => ({ tool: 'python', version, source: 'pyproject.toml' });

test('a new version that the listed one does not fit is told with what to do', () => {
  const [note, ...others] = notesFor([node('20.18.1', '.nvmrc')], [node('22', '.nvmrc')], {
    nodejs: '20.18.1',
  });
  assert.equal(others.length, 0);
  assert.match(note, /環境 chosen に登録した版が合いません。node 22（\.nvmrc）/);
  assert.match(note, /に対して登録は 20\.18\.1。/);
  assert.match(note, /動作は未確認です。.*合う環境を指定した新しい依頼/);
});

test('an edit is not mentioned unless its new version is known not to fit', () => {
  const base = node('20', 'package.json');
  const next = node('22', base.source);
  const listed = { node: '20.19.0' };
  const go = (version: string): ToolNeed => ({ tool: 'go', version, source: 'go.mod' });
  const cases: [name: string, notes: string[]][] = [
    // The environment was chosen for the new version, as the guide recommends.
    ['a move to the listed version', notesFor([base], [next], { node: '22.14.0' })],
    ['the same with minor versions', notesFor([python('3.11')], [python('3.13')], { python: '3.13.1' })],
    ['an ordinary update', notesFor([go('>=1.22')], [go('>=1.23')], { go: '1.24.2' })],
    ['a wider range', notesFor([python('>=3.11,<3.12')], [python('>=3.11,<3.14')], { python: '3.11.11' })],
    ['a line that is older than the listed one', notesFor([base], [node('18', base.source)], listed)],
    ['the same version', notesFor([base], [base], listed)],
    ['another spacing', notesFor([python('>=3.11, <3.12')], [python('>=3.11,<3.12')], { python: '3.11' })],
    ['no version left', notesFor([base], [], listed)],
    ['no version before', notesFor([{ tool: 'node', source: base.source }], [next], listed)],
    ['another file', notesFor([base], [node('22', 'tools/package.json')], listed)],
    ['a tool that is not listed', notesFor([base], [next], { go: '1.26' })],
    ['an environment without a list', notesFor([base], [next])],
    // The note about the changed places tells this already.
    ['an earlier conflict', notesFor([node('<20', base.source)], [next], listed)],
  ];
  for (const [name, notes] of cases) assert.deepEqual(notes, [], name);
  assert.deepEqual(versionNotes({}, {}, [base]), []);
});

test('a long list is shortened, but says how much is missing', () => {
  const needs = Array.from({ length: 5 }, (_, i) => node('<20', `apps/${i}/package.json`));
  const conflicts = compare(
    needs.map((_, i) => `apps/${i}/page.js`),
    needs,
  );
  assert.equal(conflicts.length, 5);
  assert.match(listConflicts(conflicts), /apps\/2\/page\.js: [^、]*、ほか 2 件$/);
});
