import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { repositoryPermission } from '../../src/permit.js';
import { base, parse, rejects, sample } from './support.js';

/** Every line becomes a field of the section or an entry below one. */
const access = (...lines: readonly string[]): string =>
  `${sample}git_access:\n${lines.map((line) => `  ${line}\n`).join('')}`;

test('the access to Git is resolved without opening anything', () => {
  const text = access(
    'repositories: [https://github.com/example/, git@git.example.org:team/rules.git]',
    'directories: [./guides, ~/guides]',
    'credentials:',
    '  GitHub.com: env:GIT_TOKEN',
    '  git.example.org:8443: op://vault/item/field',
    'checkouts:',
    '  https://GitHub.com/example/shop.git: ./shop',
  );
  assert.deepEqual(parse(text).git_access, {
    repositories: ['https://github.com/example/', 'git@git.example.org:team/rules.git'],
    directories: [`${base}/guides`, join(homedir(), 'guides')],
    // Written like the parser of URLs returns them, so that a comparison finds them.
    credentials: { 'github.com': 'env:GIT_TOKEN', 'git.example.org:8443': 'op://vault/item/field' },
    checkouts: { 'https://github.com/example/shop.git': `${base}/shop` },
  });
});

test('guidance on this host is stated for a registration, by an unambiguous place', () => {
  const text = access(
    'directories: [~/team-context]',
    'guidance:',
    '  stock: {repo: ~/team-context}',
    '  mono: {repo: /srv/mono, ref: main, path: contexts/team}',
    '  root: {repo: /srv/rules/, path: .}',
  );
  assert.deepEqual(parse(text).git_access?.guidance, {
    stock: { repo: join(homedir(), 'team-context') },
    // Not covered by the directories, which only matters to this one project when it is read.
    mono: { repo: '/srv/mono', ref: 'main', path: 'contexts/team' },
    root: { repo: '/srv/rules', path: '.' },
  });

  const cases: [entry: string, expected: RegExp][] = [
    ['stock:', /guidance\.stock: repo には/],
    ['stock: ~/team-context', /guidance\.stock には項目の集まり/],
    ['stock: {path: contexts}', /guidance\.stock: repo には/],
    ['stock: {repo: ./team-context}', /guidance\.stock: repo には.*相対パスは使えません/],
    ['stock: {repo: "~"}', /guidance\.stock: repo には/],
    ['stock: {repo: https://git.example.org/team/rules.git}', /guidance\.stock: repo には.*URL/],
    ['stock: {repo: "git@git.example.org:team/rules"}', /guidance\.stock: repo には/],
    ['stock: {repo: "file:///srv/rules"}', /guidance\.stock: repo には/],
    ['stock: {repo: ~/.ssh}', /guidance\.stock: .*鍵や認証情報/],
    ['stock: {repo: /srv/rules, ref: refs/heads/main}', /guidance\.stock: ref には/],
    [`stock: {repo: /srv/rules, ref: ${'a'.repeat(40)}}`, /guidance\.stock: ref には/],
    ['stock: {repo: /srv/rules, path: ../other}', /guidance\.stock: path には/],
    ['stock: {repo: /srv/rules, path: /srv/other}', /guidance\.stock: path には/],
    ['stock: {repo: /srv/rules, format: kouba}', /guidance\.stock\.format は未定義の項目/],
    ['"a b": {repo: /srv/rules}', /guidance に不正な名前/],
  ];
  for (const [entry, expected] of cases) rejects(access('guidance:', `  ${entry}`), expected);
  // A blank field would select the current content, the whole folder or the guidance in Git.
  for (const field of ['ref', 'path']) {
    const blank = access('guidance:', `  stock: {repo: /srv/rules, ${field}: }`);
    rejects(blank, new RegExp(`guidance\\.stock\\.${field} の値がありません`));
  }
  rejects(access('guidance:'), /git_access\.guidance の値がありません/);
});

test('added checks state the project and the repository that they are meant for', () => {
  const urls = 'url: https://GitHub.com/example/context.git, repository: git@git.example.org:team/shop.git';
  const added = (entry: string): string => access('added_checks:', `  stock: {web: ${entry}}`);
  assert.deepEqual(parse(added(`{${urls}, checks: [[npm, run, e2e], [lint]]}`)).git_access, {
    added_checks: {
      stock: {
        web: {
          url: 'https://github.com/example/context.git',
          repository: 'git@git.example.org:team/shop.git',
          checks: [['npm', 'run', 'e2e'], ['lint']],
        },
      },
    },
  });

  const nine = JSON.stringify(Array.from({ length: 9 }, (_, index) => [`check-${index}`]));
  const cases: [entry: string, expected: RegExp][] = [
    ['[[lint]]', /added_checks\.stock\.web には項目の集まり/],
    ['{checks: [[lint]]}', /added_checks\.stock\.web: url: /],
    ['{url: https://github.com/example/context, checks: [[lint]]}', /web: repository: /],
    [`{${urls}}`, /web: 1〜8件の検証コマンド/],
    [`{${urls}, checks: [[]]}`, /web: .*検証コマンド/],
    [`{${urls}, checks: [[lint], [lint]]}`, /web: checks に同じ検証/],
    [`{${urls}, checks: ${nine}}`, /web: 1〜8件の検証コマンド/],
    [`{${urls}, checks: [[lint]], image: worker}`, /web\.image は未定義の項目/],
  ];
  for (const [entry, expected] of cases) rejects(added(entry), expected);
});

test('an omitted list of repositories is not the same as an empty one', () => {
  assert.equal(parse(sample).git_access, undefined);
  assert.deepEqual(parse(access('directories: [./guides]')).git_access, { directories: [`${base}/guides`] });
  for (const blank of ['', ' null', ' ~', " ''"]) {
    rejects(`${sample}git_access:${blank}\n`, /^Error: git_access の値がありません/);
    rejects(access(`repositories:${blank}`), /git_access\.repositories の値がありません/);
  }
  // Leaving it out is not a way to permit everything.
  rejects(access('repositories: []'), /git_access\.repositories が空です.*省くと.*だけを使えます/);
});

test('an unusable entry is named by its position', () => {
  const cases: [lines: string[], expected: RegExp][] = [
    [['repositories: [https://github.com/example/shop, ../shop]'], /repositories の 2 件目/],
    [['repositories: [http://git.example.org/shop]'], /repositories の 1 件目.*https/],
    [["directories: ['']"], /directories の 1 件目/],
    [['directories: [./.ssh]'], /directories の 1 件目/],
    [['credentials:', '  github.com/example: env:TOKEN'], /credentials の 1 件目.*ホスト名/],
    [['credentials:', '  "": env:TOKEN'], /credentials の 1 件目/],
    [['credentials:', '  github.com:'], /credentials の 1 件目 には文字列/],
    [['checkouts:', '  ../shop: ./shop'], /checkouts の 1 件目/],
    [['checkouts:', '  https://github.com/example/shop: ./.ssh/shop'], /checkouts の 1 件目/],
    [['token: value'], /git_access\.token は未定義の項目/],
  ];
  for (const [lines, expected] of cases) rejects(access(...lines), expected);
});

test('the permission reads an entry like the check of the settings', () => {
  const registered = 'https://github.com/example/project-context';
  const load = (entry: string) =>
    parse(access(`repositories: ${JSON.stringify([registered, entry])}`)).git_access;
  for (const [entry, inside, outside] of [
    [
      'https://GitHub.com:443/Example/shop.git',
      'git@github.com:example/shop',
      'https://github.com/example/shop-2',
    ],
    ['https://github.com/Example/', 'https://github.com/example/shop', 'https://github.com/example-2/shop'],
    [
      'https://git.example.org:8443/team/',
      'https://git.example.org:8443/team/sub/shop',
      'https://git.example.org/team/shop',
    ],
    ['git@git.example.org:team/', 'git@git.example.org:team/shop', 'git@git.example.org:/team/shop'],
  ] as const) {
    const policy = { access: load(entry), registered, shared: true };
    assert.equal(repositoryPermission(inside, policy), 'granted', inside);
    assert.equal(repositoryPermission(outside, policy), 'denied', outside);
  }
  // A list that skipped the check is refused as a whole, not read in another way.
  for (const entry of [
    'https://github.com/',
    'https://github.com/example/shop/',
    'https://git.example.org/team//',
    'https://git.example.org/team/../',
    'http://git.example.org/team/',
    'https://synthetic@git.example.org/team/',
    'git@git.example.org:team/%61pp/',
    '/srv/git/',
  ]) {
    const policy = { access: { repositories: [registered, entry] }, registered, shared: true };
    assert.throws(() => load(entry), /git_access\.repositories の 2 件目/, entry);
    assert.throws(() => repositoryPermission(registered, policy), /git_access\.repositories の2件目/, entry);
  }
});

test('two spellings of one host or repository are not both accepted', () => {
  rejects(
    access('credentials:', '  github.com: env:FIRST', '  GitHub.com:443: env:SECOND'),
    /credentials に同じ対象が複数/,
  );
  rejects(
    access('checkouts:', '  https://github.com/example/shop: ./a', '  git@github.com:Example/shop.git: ./b'),
    /checkouts に同じ対象が複数/,
  );
});

test('an error never repeats what could be a token', () => {
  for (const lines of [
    ['repositories: [https://synthetic@github.com/example/shop]'],
    ['credentials:', '  synthetic@github.com: env:TOKEN'],
    ['credentials:', '  github.com: synthetic value'],
    ['checkouts:', '  https://synthetic@github.com/example/shop: ./shop'],
    ['checkouts:', '  https://synthetic@github.com/example/shop: [./shop]'],
    ['guidance:', '  stock: {repo: "https://synthetic@github.com/example/rules"}'],
    ['added_checks:', '  stock: {web: {url: "https://synthetic@github.com/example/rules"}}'],
  ]) {
    assert.throws(
      () => parse(access(...lines)),
      (error) => error instanceof Error && !`${error.stack} ${String(error.cause)}`.includes('synthetic'),
      lines.join(),
    );
  }
});
