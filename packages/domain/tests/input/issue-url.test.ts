import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseIssueUrl } from '../../src/input.js';

test('the address names the repository and the number', () => {
  const cases: [string, string, number][] = [
    ['https://github.com/example/warehouse/issues/42', 'example/warehouse', 42],
    ['https://github.com/Example/.github/issues/1', 'Example/.github', 1],
    ['https://github.com/example/a.b_c-d/issues/2147483647', 'example/a.b_c-d', 2147483647],
  ];
  for (const [url, github, number] of cases) assert.deepEqual(parseIssueUrl(url), { github, number }, url);
});

test('an address that could mean something else is refused without repeating it', () => {
  const base = 'https://github.com/example/warehouse';
  for (const url of [
    '',
    '42',
    base,
    `${base}/issues`,
    `${base}/issues/0`,
    `${base}/issues/042`,
    `${base}/issues/42/`,
    `${base}/issues/42?synthetic=1`,
    `${base}/issues/42#issuecomment-1`,
    `${base}/issues/42\n`,
    `${base}/pull/42`,
    'http://github.com/example/warehouse/issues/42',
    'https://synthetic@github.com/example/warehouse/issues/42',
    'https://github.com.example.org/example/warehouse/issues/42',
    'https://example.org/example/warehouse/issues/42',
    'https://github.com/example/./issues/42',
    'https://github.com/example/../issues/42',
    'https://github.com/example/a..b/issues/42',
    'https://github.com/example/group/warehouse/issues/42',
  ]) {
    assert.throws(
      () => parseIssueUrl(url),
      (error: Error) => /Issue の URL は/.test(error.message) && !error.message.includes('synthetic'),
      url,
    );
  }
  assert.throws(() => parseIssueUrl(`${base}/issues/2147483648`), /Issue 番号/);
});

test('enterprise issues require their own configured host', () => {
  const url = 'https://git.example.org/team/paper/issues/42';
  assert.throws(() => parseIssueUrl(url, ['other.example.org']));
  assert.deepEqual(parseIssueUrl(url, ['git.example.org']), {
    github: 'git.example.org/team/paper',
    number: 42,
  });
});
