import assert from 'node:assert/strict';
import { test } from 'node:test';

import { exactVersion, readableVersion, versionFits } from '../../src/project/versions.js';

test('a version only fits or fails if the texts settle it', () => {
  const cases: [tool: string, stated: string, installed: string, expected: boolean | undefined][] = [
    ['node', '>=24', '26.1.0', true],
    ['node', '>=24', '22', false],
    // The installed version is only known in part.
    ['node', '>=24.5', '24', undefined],
    ['node', '>= 20 < 23', '24', false],
    ['node', '20.x || 22.x', '22.3.1', true],
    ['node', '^20.1 || ^22', '24.0.0', false],
    ['node', '~22.4', '22.5.0', false],
    ['node', '*', '24', true],
    ['go', '>=1.25.3', '1.26', true],
    ['go', '>=1.25.3', '1.25', undefined],
    ['go', '>=1.25.3', '1.24.9', false],
    ['python', '>=3.11,<3.14', '3.13', true],
    ['python', '~=3.11', '3.13.2', true],
    ['python', '==3.12.*', '3.13.2', false],
    ['java', '>=1.8', '21', true],
    ['java', '17', '1.8.0', false],
    ['playwright', '^1.55.0', '1.61.0', true],
  ];
  for (const [tool, stated, installed, expected] of cases) {
    assert.equal(versionFits(tool, stated, installed), expected, `${tool} ${stated} / ${installed}`);
  }
});

test('a version without an operator names a line of releases', () => {
  assert.equal(versionFits('node', '24.1.0', '24.11.0'), true);
  assert.equal(versionFits('node', '24', '22.9.0'), false);
  // The project may work with a newer line, but nobody has said so.
  assert.equal(versionFits('node', '24', '26'), undefined);
  assert.equal(versionFits('python', '3.12.4', '3.12'), true);
  assert.equal(versionFits('python', '3.12', '3.11.9'), false);
  assert.equal(versionFits('python', '3.12', '3.13'), undefined);
  assert.equal(versionFits('playwright', '1.55.0', '1.61.0'), undefined);
});

test('an unknown version settles nothing', () => {
  for (const installed of ['', 'latest', '*']) assert.equal(versionFits('node', '>=24', installed), undefined);
  for (const stated of ['', 'lts/*', '!=24.1', '20 - 26']) {
    assert.equal(versionFits('node', stated, '24.0.0'), undefined, stated);
  }
});

test('an exact version is complete and readable', () => {
  for (const text of ['1.56.1', '1.57.0-beta-2', '21.0.2+13']) {
    assert.deepEqual([exactVersion(text), readableVersion(text)], [true, text]);
  }
  for (const text of ['', '1.56', '^1.56.1', '1.56.1 || 2', '1.56.x', '1.56.1 and more', 'latest']) {
    assert.equal(exactVersion(text), false, text);
  }
});

test('only a version is passed on from a project', () => {
  assert.equal(readableVersion(' >=20\n <25 '), '>=20 <25');
  assert.equal(readableVersion('1.26rc1'), '1.26rc1');
  assert.equal(readableVersion('21.0.2+13.0.LTS'), '21.0.2+13.0.LTS');
  const others = ['', '||', 'lts/*', '${{ matrix.node }}', '24 and run the script', `24${' '.repeat(80)}`];
  for (const text of others) assert.equal(readableVersion(text), undefined, text);
});
