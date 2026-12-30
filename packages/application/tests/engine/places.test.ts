import assert from 'node:assert/strict';
import test from 'node:test';

import { maxPlaces, type ToolNeed } from '@sacty/contracts/job';
import type { Survey } from '@sacty/contracts/task';

import { needsAbove, placeNeeds } from '../../src/engine/places.js';

const node: ToolNeed = { tool: 'node', version: '>=24', source: 'apps/shop/package.json' };
const python: ToolNeed = { tool: 'python', version: '>=3.12', source: 'tools/report/pyproject.toml' };
const manifests = ['apps/shop/package.json', 'package.json', 'tools/report/pyproject.toml'];

function survey(changes: Partial<Survey>): Survey {
  return { commit: 'c0ffee', files: 1, bytes: 1, tests: 0, ...changes };
}

test('each place has its own needs, and what can apply to any of them stays apart', () => {
  const common: ToolNeed[] = [
    { tool: 'make', source: '検証 1' },
    { tool: 'node', version: '>=22', source: 'package.json' },
    { tool: 'node', version: '24', source: '.github/workflows/test.yml ほか 1 件' },
  ];
  const report = survey({ manifests, needs: [...common, node, python] });
  assert.deepEqual(placeNeeds(report, ['apps/shop', 'tools/report', 'docs']), {
    needs: common,
    places: [
      { path: 'apps/shop', needs: [node], definitions: ['apps/shop/package.json'] },
      { path: 'tools/report', needs: [python], definitions: ['tools/report/pyproject.toml'] },
      { path: 'docs' },
    ],
  });
});

test('a wide limit, or none, is divided by the packages inside', () => {
  const report = survey({ manifests, needs: [node, python] });
  const paths = (allowed?: string[]) => placeNeeds(report, allowed).places?.map(({ path }) => path);
  assert.deepEqual(paths(['apps', 'tools']), ['apps', 'tools', 'apps/shop', 'tools/report']);
  assert.deepEqual(paths(), ['.', 'apps/shop', 'tools/report']);
  // The innermost place counts, however short its name is.
  const nested = [
    { tool: 'node', source: 'a/package.json' },
    { tool: 'go', source: 'a/b/go.mod' },
  ];
  const inner = placeNeeds(survey({ manifests: ['a/b/go.mod', 'a/package.json'], needs: nested }));
  assert.deepEqual(inner.places, [
    { path: '.' },
    { path: 'a', needs: [nested[0]], definitions: ['a/package.json'] },
    { path: 'a/b', needs: [nested[1]], definitions: ['a/b/go.mod'] },
  ]);
});

test('a place whose tool the survey named elsewhere still shows its definition', () => {
  const files = ['services/a/requirements.txt', 'services/b/requirements.txt'];
  const needs = [{ tool: 'python', source: files[0] }];
  assert.deepEqual(placeNeeds(survey({ manifests: files, needs }), ['services/a', 'services/b']).places, [
    { path: 'services/a', needs, definitions: [files[0]] },
    { path: 'services/b', definitions: [files[1]] },
  ]);
});

test('only an offered place shows what the survey has recorded about it', () => {
  const notes = [{ text: '会計の画面', source: 'README.md' }];
  const place_notes = { 'apps/shop': notes, 'apps/other': notes };
  const report = survey({ manifests, needs: [node, python], place_notes });
  const { places = [] } = placeNeeds(report, ['apps/shop', 'tools/report', 'constructor']);
  assert.deepEqual(
    places.map((place) => [place.path, place.notes]),
    [
      ['apps/shop', notes],
      ['tools/report', undefined],
      ['constructor', undefined],
    ],
  );
  assert.deepEqual(placeNeeds(survey({ manifests, needs: [node], place_notes }), ['apps/shop']), {
    needs: [node],
  });
});

test('a need above the places belongs to the chosen ones only if none below it is left out', () => {
  const root: ToolNeed = { tool: 'node', version: '>=22', source: 'package.json' };
  const java: ToolNeed = { tool: 'java', version: '21', source: 'apps/pom.xml、ビルドの実行を許す範囲' };
  const pipeline: ToolNeed = { tool: 'go', version: '1.25', source: '.github/workflows/test.yml ほか 1 件' };
  const report = survey({ manifests, needs: [root, java, pipeline, python] });
  const offered = placeNeeds(report, ['apps/shop', 'apps/desk', 'tools/report']);
  assert.deepEqual(offered.needs, [root, java, pipeline]);

  assert.deepEqual(needsAbove(offered, ['apps/shop']), []);
  assert.deepEqual(needsAbove(offered, ['apps/shop', 'tools/report']), []);
  assert.deepEqual(needsAbove(offered, ['apps/shop', 'apps/desk']), [java]);
  // Whatever the CI uses is no condition for any place.
  assert.deepEqual(needsAbove(offered, ['apps/shop', 'apps/desk', 'tools/report']), [root, java]);
  // Without places to choose from, an answer does not say what it is about.
  assert.deepEqual(needsAbove({ needs: [root] }, []), []);
});

test('without different places, the needs stay as the survey reports them', () => {
  const root = [{ tool: 'node', source: 'package.json' }];
  const many = Array.from({ length: maxPlaces }, (_, index) => `docs/${index}`);
  const cases: [Partial<Survey>, string[] | undefined][] = [
    [{ manifests, needs: root }, ['src', 'test']],
    [{ manifests, needs: [node] }, ['apps/shop']],
    [{ manifests: ['package.json'], needs: root }, undefined],
    [{ manifests, needs: [node] }, ['apps/shop', ...many]],
    // An older survey has neither, and an older runtime does not know the fields.
    [{}, ['src', 'test']],
  ];
  for (const [changes, allowed] of cases) {
    assert.deepEqual(placeNeeds(survey(changes), allowed), { needs: changes.needs });
  }
});
