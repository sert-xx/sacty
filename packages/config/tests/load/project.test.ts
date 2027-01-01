import assert from 'node:assert/strict';
import { test } from 'node:test';

import { destination, pageId, validateProject } from '../../src/load.js';
import { edit, example, parse, rejects, sample, withDefaults, withProject } from './support.js';

test('an empty range never selects the whole project', () => {
  for (const fields of [
    'source_paths:',
    'source_paths: null',
    "source_paths: ''",
    'allowed_paths: &empty null\n    source_paths: *empty',
    'source_paths: []',
    'allowed_paths:',
    'allowed_paths: []',
    'source_paths: [../src]',
    'source_paths: [src, src]',
    'source_paths: [.env]',
    'source_paths: [src]\n    allowed_paths: [test]',
    'source_paths: [src]\n    allowed_paths: [src2]',
    'allowed_paths: [.github/workflows/ci.yml]',
  ]) {
    rejects(withProject(fields), /projects\.example.*(?:source_paths|allowed_paths)/);
  }
});

test('the readable range limits the editable one', () => {
  assert.equal(example(sample).allowed_paths, undefined);
  assert.deepEqual(example(withProject('source_paths: [src, test]')).allowed_paths, ['src', 'test']);
  const narrow = example(withProject('source_paths: [src, test]\n    allowed_paths: [src/app.js]'));
  assert.deepEqual([narrow.source_paths, narrow.allowed_paths], [['src', 'test'], ['src/app.js']]);
});

test('a local project needs a safe path, branch and command', () => {
  rejects(edit(sample, '    path: ./example\n', ''), /リポジトリのパス/);
  rejects(edit(sample, './example', './.ssh'), /リポジトリのパス/);
  rejects(edit(sample, '[[node, --test]]', '[]'), /1〜8件/);
  rejects(edit(sample, '[[node, --test]]', `[${Array(9).fill('[node]').join()}]`), /1〜8件/);
  for (const branch of ['--upload-pack', 'a..b', 'a//b', 'a/', 'a.', 'a.lock']) {
    rejects(withProject(`branch: ${branch}`), /branch が不正/);
  }
  for (const github of ['owner', '/owner/name', 'owner/..', 'owner/name/other']) {
    rejects(withProject(`github: ${github}`), /owner\/repo/);
  }
  rejects(withProject('contexts: [missing]'), /未定義のコンテキスト/);
  rejects(withProject('backends: [missing]'), /未定義の実行先/);
});

test('notes have an orchestrator but no repository', () => {
  const notes = edit(sample, '    path: ./example\n    checks: [[node, --test]]\n', '    source: notes\n');
  const project = example(notes);
  assert.deepEqual([project.path, project.branch, project.checks], ['', '', []]);
  rejects(withDefaults('orchestration: false', notes), /統括を設定/);
  for (const field of [
    'path: ./example',
    'branch: main',
    'checks: [[node, --test]]',
    'source_paths: [lib]',
    'allowed_paths: [lib]',
    'max_lines: 40',
  ]) {
    rejects(edit(notes, 'source: notes', `source: notes\n    ${field}`), /source: notes/);
  }
});

test('a project on GitHub needs an environment that can fetch it', () => {
  const remote = edit(sample, 'path: ./example', 'source: github\n    github: acme/app');
  rejects(remote, /workspace: task/);
  const shared = edit(remote, 'kind: docker', 'kind: docker, workspace: task');
  assert.equal(example(shared).github, 'acme/app');
  rejects(edit(shared, 'github: acme/app', 'github: acme/app\n    path: ./example'), /path は省略/);
  rejects(edit(shared, '\n    github: acme/app', ''), /github だけを指定/);
});

test('some features need an orchestrator', () => {
  const comparison = (command: string, input: string): string =>
    withProject(`comparison: {command: [${command}], input: '${input}'}`);
  const valid = comparison('/opt/bin/observe', '操作の一覧');
  assert.deepEqual(example(valid).comparison, { command: ['/opt/bin/observe'], input: '操作の一覧' });
  for (const text of [
    withDefaults('orchestration: false', valid),
    comparison('./observe', '操作の一覧'),
    comparison('/opt/../observe', '操作の一覧'),
    comparison('/opt/bin/observe', ''),
  ]) {
    rejects(text, /comparison には/);
  }
  const carry = withProject('carry_corrections: true');
  assert.equal(example(carry).carry_corrections, true);
  rejects(withDefaults('orchestration: false', carry), /carry_corrections には/);
});

test('an inspection refers to one registered check', () => {
  const inspect = (...items: string[]): string => withProject(`inspections: [${items.join()}]`);
  const one = '{check: 1, title: 版の固定, scope: 依存の宣言, impact: 再現性の低下}';
  assert.equal(example(inspect(one)).inspections?.length, 1);
  for (const items of [
    [one, one],
    [edit(one, 'check: 1', 'check: 0')],
    [edit(one, 'check: 1', 'check: 2')],
    [edit(one, 'check: 1, ', '')],
    [edit(one, '版の固定', '"a\\nb"')],
    [edit(one, 'scope: 依存の宣言, ', '')],
  ]) {
    rejects(inspect(...items), /検証の番号|検査の題名/);
  }
});

test('an environment keeps the checks of the project', () => {
  const environment = (fields: string, checks = '    checks: [[node, --test]]\n'): string =>
    `${edit(sample, '    checks: [[node, --test]]\n', `    environments: [web]\n${checks}`)}environments:\n  web: {${fields}}\n`;
  const config = parse(
    environment('image: worker:web, requires: [package.json], format: biome, checks: [[node, --test], [lint]]'),
  );
  assert.deepEqual(config.projects['example']?.checks, [['node', '--test']]);
  assert.deepEqual(config.environments?.['web']?.checks, [['node', '--test'], ['lint']]);

  const change = (rule: string): string => environment(`image: worker, checks_on_change: [${rule}]`);
  assert.ok(parse(change('{paths: [src/ui, index.html], command: [ui]}, {paths: [src], command: [unit]}')));
  assert.ok(parse(environment('image: worker, checks: [[lint]]', '')));
  for (const text of [
    environment("image: 'env -i'"),
    environment('image: worker, context: missing'),
    environment('image: worker, requires: [../x]'),
    environment('image: worker, requires: [.env]'),
    environment('image: worker, format: other'),
    environment('image: worker, checks: [[]]'),
    environment('image: worker, checks_on_change: [{paths: [src], command: [unit]}]', ''),
    change('{command: [unit]}'),
    change('{paths: [], command: [unit]}'),
    change('{paths: [../x], command: [unit]}'),
    change('{paths: [src/*], command: [unit]}'),
    change('{paths: [src]}'),
    change('{paths: [src], command: [node, --test]}'),
    change('{paths: [a], command: [unit]}, {paths: [b], command: [unit]}'),
    change(Array.from({ length: 8 }, (_, index) => `{paths: [src], command: [unit-${index}]}`).join()),
    withProject('environments: [missing]'),
  ]) {
    rejects(text, /environments|作業環境|検証/);
  }
});

const pages = `pages:
      operations:
        provider: confluence
        site: https://example.atlassian.net
        space: 32
        parent: "54"
        title: 入庫
        email: writer@example.org
        secret: env:SYNTHETIC_REFERENCE
      manuals:
        provider: notion
        parent: 11111111222233334444555555555555
        title: 出庫
        mock_url: http://127.0.0.1:5413`;

test('a page has a registered parent and a reference to its login', () => {
  const project = example(withProject(pages));
  const operations = project.pages?.['operations'];
  const manuals = project.pages?.['manuals'];
  assert.ok(operations);
  assert.ok(manuals);
  assert.equal(pageId(operations, operations.parent), '54');
  assert.equal(pageId(manuals, manuals.parent), '11111111-2222-3333-4444-555555555555');
  assert.equal(
    destination(manuals),
    destination({ ...manuals, parent: '11111111-2222-3333-4444-555555555555' }),
  );
  assert.notEqual(destination(manuals), destination({ ...manuals, title: '入庫' }));
});

test('an unsafe page is rejected without naming the login', () => {
  for (const [from, to] of [
    ['https://example.atlassian.net', 'https://example.atlassian.net.evil.test'],
    ['https://example.atlassian.net', 'https://example@sub.atlassian.net'],
    ['https://example.atlassian.net', 'http://example.atlassian.net'],
    ['writer@example.org', 'a:b@example.org'],
    ['writer@example.org', 'a b'],
    ['env:SYNTHETIC_REFERENCE', 'bad value'],
    ['operations:', 'bad/name:'],
    ['provider: confluence', 'provider: other'],
    ['provider: confluence', 'provider:'],
    ['127.0.0.1:5413', 'localhost:5413'],
    ['127.0.0.1:5413', '127.0.0.1:65536'],
    ['127.0.0.1:5413', '127.0.0.1:4321/path'],
    ['mock_url:', 'secret: env:SYNTHETIC_REFERENCE\n        mock_url:'],
    ['11111111222233334444555555555555', '../other'],
    ['"54"', '"0"'],
    ['space: 32', 'space: 32?x=1'],
    ['title: 入庫', 'title: " 入庫"'],
    ['provider: notion', 'provider: notion\n        space: 1'],
  ] as const) {
    assert.throws(
      () => parse(withProject(edit(pages, from, to))),
      (error) => error instanceof Error && !error.message.includes('SYNTHETIC'),
      to,
    );
  }
  const copy = pages.slice(pages.indexOf('manuals:')).replace('manuals:', 'other:');
  rejects(withProject(`${pages}\n      ${copy}`), /同じ親/);
});

test('a resolved project can be checked again', () => {
  const config = parse(sample);
  const { example: project } = config.projects;
  assert.ok(project);
  validateProject(project, config);
  assert.throws(() => validateProject({ ...project, branch: '../main' }, config), /branch/);
  assert.throws(() => validateProject({ ...project, backends: ['other'] }, config), /実行先/);
});
