import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { ProjectDefinition } from '@sacty/contracts/project';

import { readDefinition } from '../src/definition.js';
import { draftFromExport, draftRegistration } from '../src/project-export.js';
import type { ExportDraft } from '../src/project-export.js';

/** The form that v1.31.0 exports, with every field that it can have. */
const original = readFileSync(new URL('./fixtures/project-export-v5.json', import.meta.url), 'utf8');

const context = { repo: 'https://git.example.org/team/rules.git' };
const repo = (path: string, more: object = {}) => ({
  scope: 'repo',
  target: `https://github.com/${path}`,
  ...more,
});
const org = (name: string, more: object = {}) => ({
  scope: 'org',
  target: `https://github.com/${name}`,
  ...more,
});

const exported = (project: object, file: object = {}) =>
  JSON.stringify({ sacty: 'project', version: 5, project: { name: 'app', targets: [], ...project }, ...file });

const draft = (project: object): ExportDraft => draftFromExport(exported(project));

const codes = ({ open }: ExportDraft) => open.map(({ code }) => code);

/** Reads the texts as v2 does when somebody has pushed them. */
function define({ files: { project = '', repositories } }: ExportDraft): ProjectDefinition {
  const reading = readDefinition('registered', {
    project: Buffer.from(project),
    repositories: Buffer.from(repositories),
  });
  assert.ok(reading.definition, reading.fault?.message);
  assert.equal(reading.definition.faults, undefined);
  return reading.definition;
}

/** Everything that is marked as synthetic stands for something confidential. */
function hides(text: string): void {
  assert.doesNotMatch(text, /synthetic/i);
}

function refuses(text: string, expected: RegExp): void {
  assert.throws(
    () => draftFromExport(text),
    (error: Error) => {
      assert.match(error.message, expected, text);
      hides(error.message);
      return true;
    },
  );
}

test('an export of v1.31.0 becomes both files and the open decisions', () => {
  const result = draftFromExport(original);
  assert.equal(
    result.files.project,
    `version: 1
name: 在庫管理
context:
  format: sacty-v1
  repo: git@github.com:example/team-context.git
  ref: main
  path: contexts/stock
`,
  );
  assert.equal(
    result.files.repositories,
    `repositories:
  example-warehouse:
    repository: https://github.com/example/warehouse
  example-labs-warehouse:
    repository: https://github.com/example-labs/warehouse
  scanner:
    repository: https://git.example.org/team/scanner
`,
  );
  assert.deepEqual(codes(result), ['organization', 'environment']);
  assert.match(result.open[0].message, /^https:\/\/github\.com\/example-team の下の/);
  assert.match(result.open[1].message, /^example-labs-warehouse は/);
  assert.ok(result.open.every(({ blocks }) => blocks === undefined));
  assert.deepEqual(result.omitted, { tickets: 1, composes: 1, deployment_watch: false });
  assert.deepEqual(result.repositories, [
    'git@github.com:example/team-context.git',
    'https://github.com/example/warehouse',
    'https://github.com/example-labs/warehouse',
    'https://git.example.org/team/scanner',
  ]);
  assert.ok(result.notes.some((note) => /^scanner は github\.com の外/.test(note)));
  hides(JSON.stringify(result));

  const { name, context: guidance, targets } = define(result);
  assert.equal(name, '在庫管理');
  assert.deepEqual(guidance, {
    format: 'sacty-v1',
    repo: 'git@github.com:example/team-context.git',
    ref: 'main',
    path: 'contexts/stock',
  });
  // No target may look as if somebody had chosen its environments or its checks.
  for (const target of Object.values(targets)) assert.deepEqual(Object.keys(target), ['repository']);
});

test('other versions, other files and unknown fields are refused as a whole', () => {
  for (const version of [1, 2, 3, 4, 6, '5', null]) {
    // An older version also has other fields, but the version explains more.
    refuses(exported({ notification: { url: 'synthetic' } }, { version }), /版 5 のファイルだけ/);
  }
  for (const text of ['[]', 'null', '"synthetic"', '{"version":5}', exported({}, { sacty: 'task' })]) {
    refuses(text, /エクスポートしたプロジェクトではありません/);
  }
  refuses('{"synthetic": ', /JSONの形式/);
  refuses('{"sacty":"project","version":5,"version":5}', /重複/);

  const unknown = { synthetic_token: 'synthetic' };
  refuses(exported({}, unknown), /^ファイルに、.*エクスポートしない項目/);
  refuses(exported(unknown), /（project）に、.*エクスポートしない項目/);
  refuses(exported({ githubAccounts: { 'github.com': 'synthetic' } }), /エクスポートしない項目/);
  refuses(exported({ context: { ...context, ...unknown } }), /（context）に、.*エクスポートしない項目/);
  refuses(exported({ targets: [repo('a/b'), org('c', unknown)] }), /2 件目の対象に、.*エクスポートしない項目/);
  refuses(original.replace('"name": "在庫管理"', '"__proto__": {"name": "synthetic"}'), /エクスポートしない/);
});

test('a value of another type is refused without showing it', () => {
  for (const [project, expected] of [
    [{ name: ['synthetic'] }, /（name）を読み取れません/],
    [{ name: ' ' }, /（name）を読み取れません/],
    [{ targets: { synthetic: 1 } }, /（targets）を読み取れません/],
    [{ targets: ['synthetic'] }, /1 件目の対象を読み取れません/],
    [{ targets: [{ scope: 'synthetic', target: 'https://github.com/a/b' }] }, /1 件目の対象を/],
    [{ targets: [{ scope: 'repo' }] }, /1 件目の対象を/],
    [{ targets: [repo('a/b', { image: { synthetic: 1 } })] }, /1 件目の対象のイメージを/],
    [{ context: 'synthetic' }, /（context）を読み取れません/],
    [{ context: { ref: 'synthetic' } }, /（context）を読み取れません/],
    [{ context: { ...context, path: '' } }, /（context）を読み取れません/],
    [{ tickets: 'synthetic' }, /（tickets）を読み取れません/],
    [{ sharedComposes: { synthetic: 1 } }, /（sharedComposes）を読み取れません/],
    // v1 compares without the letter case.
    [{ targets: [repo('a/b'), repo('A/B')] }, /2 件目の対象は、前の対象と同じ/],
  ] as const) {
    refuses(exported(project), expected);
  }
});

test('guidance that v2 cannot read as before keeps the project file back', () => {
  for (const [written, expected] of [
    [{ repo: '/srv/synthetic' }, /手元のフォルダー.*git_access\.guidance/],
    [{ repo: '~/synthetic', ref: 'main' }, /手元のフォルダー/],
    [{ repo: '../synthetic' }, /手元のフォルダー/],
    [{ repo: 'file:///srv/synthetic' }, /手元のフォルダー/],
    [{ repo: 'http://git.example.org/synthetic.git' }, /http:\/\/ は使えません/],
    [{ repo: 'git://git.example.org/synthetic.git' }, /いずれかの形/],
    [{ repo: 'https://synthetic@github.com/example/rules' }, /認証情報は書けません/],
    [{ repo: 'https://user:synthetic@github.com/example/rules' }, /認証情報は書けません/],
    [{ repo: 'https://git.example.org/rules?token=synthetic' }, /パスを確認/],
    [{ ...context, ref: '-synthetic' }, /context\.ref/],
    [{ ...context, ref: 'refs/heads/synthetic' }, /context\.ref/],
    [{ ...context, path: '../synthetic' }, /context\.path/],
    [{ ...context, path: 'synthetic/.env' }, /context\.path/],
  ] as const) {
    const result = draft({ context: written, targets: [repo('example/web')] });
    assert.equal(result.files.project, undefined);
    assert.match(result.files.repositories, /web:/);
    assert.deepEqual(codes(result), ['context']);
    assert.equal(result.open[0].blocks, true);
    assert.match(result.open[0].message, expected);
    assert.deepEqual(result.repositories, ['https://github.com/example/web']);
    hides(JSON.stringify(result));
  }
});

test('a project without guidance is told that the registered Git can bring some', () => {
  const result = draft({});
  assert.deepEqual(define(result).context, { format: 'sacty-v1', path: '.' });
  assert.deepEqual(result.open, []);
  assert.match(result.notes.join('\n'), /規約を指定していません。登録する Git の直下/);
  assert.equal(result.files.repositories, 'repositories: {}\n');
  // Without any code, there is nothing to check either.
  assert.doesNotMatch(result.notes.join('\n'), /checks/);
});

test('a name that could disguise itself is not repaired', () => {
  for (const name of ['synthetic\nname', 'synthetic\u202ename', 'synthetic'.repeat(10)]) {
    const result = draft({ name, context });
    assert.equal(result.files.project, undefined);
    assert.deepEqual(codes(result), ['name']);
    hides(JSON.stringify(result));
  }
});

test('an organization never becomes a list of repositories', () => {
  const result = draft({
    targets: [
      org('example', { image: 'nodejs' }),
      { scope: 'org', target: 'https://synthetic@github.com/other' },
      { scope: 'org', target: 'https://github.com/synthetic/too-deep' },
    ],
  });
  assert.equal(result.files.repositories, 'repositories: {}\n');
  assert.deepEqual(result.repositories, []);
  assert.deepEqual(codes(result), ['organization', 'organization', 'organization']);
  assert.match(result.open[0].message, /^https:\/\/github\.com\/example の下.*environments/);
  assert.match(result.open[1].message, /^2 件目の対象/);
  assert.doesNotMatch(result.open[1].message, /environments/);
  hides(JSON.stringify(result));
});

test('an image is never taken for an environment, whether v1 fixed it for the target or its organization', () => {
  const result = draft({
    context,
    targets: [
      org('Example', { image: 'java' }),
      repo('example/api'),
      repo('example/web', { image: 'nodejs' }),
      repo('other/tool'),
    ],
  });
  assert.deepEqual(codes(result), ['organization', 'environment']);
  assert.match(result.open[1].message, /^api、web は、v1\.31\.0 で使うイメージ/);
  assert.doesNotMatch(JSON.stringify(result), /java|nodejs/);
});

test('a target that v2 cannot use is left out and counted by its position', () => {
  const result = draft({
    context,
    targets: [
      repo('example/web'),
      { scope: 'repo', target: 'https://user:synthetic@github.com/a/b', image: 'synthetic' },
      { scope: 'repo', target: 'git@github.com:synthetic/b.git' },
      { scope: 'repo', target: 'http://github.com/synthetic/b' },
      { scope: 'repo', target: 'https://git.example.org/synthetic' },
      { scope: 'repo', target: '/srv/synthetic' },
    ],
  });
  assert.deepEqual(Object.keys(define(result).targets), ['web']);
  assert.deepEqual(codes(result), Array(5).fill('target'));
  for (const [index, { message }] of result.open.entries()) {
    assert.ok(message.startsWith(`${index + 2} 件目の対象`), message);
  }
  assert.match(result.open[0].message, /environments/);
  hides(JSON.stringify(result));
});

test('every target has a clear name, or a person chooses one', () => {
  const result = draft({
    context,
    targets: [
      repo('example/.github'),
      repo('example/123'),
      repo('example/null'),
      repo('one/web'),
      repo('two/web'),
      repo('a-b/c'),
      repo('x/c'),
      repo('a/b-c'),
      repo('y/b-c'),
      { scope: 'repo', target: 'https://git.example.org/Example/app' },
    ],
  });
  const { targets } = define(result);
  assert.deepEqual(
    Object.fromEntries(Object.entries(targets).map(([name, { repository }]) => [name, repository])),
    {
      'example-.github': 'https://github.com/example/.github',
      123: 'https://github.com/example/123',
      null: 'https://github.com/example/null',
      'one-web': 'https://github.com/one/web',
      'two-web': 'https://github.com/two/web',
      'x-c': 'https://github.com/x/c',
      'y-b-c': 'https://github.com/y/b-c',
      app: 'https://git.example.org/Example/app',
    },
  );
  // Both would be called a-b-c.
  assert.deepEqual(codes(result), ['target', 'target']);
  assert.match(result.open[0].message, /^https:\/\/github\.com\/a-b\/c は/);
  assert.match(result.open[1].message, /^https:\/\/github\.com\/a\/b-c は/);
});

test('the text of the files reads back as the same values', () => {
  for (const name of ['true', '1.0', '# app', 'app: "x" #1', "it's {a}", '- a', '*a', ' app ', '在庫 📦']) {
    assert.equal(define(draft({ name, context })).name, name);
  }
  for (const ref of ['1.0', '1e3', 'true', 'v1.2', 'feature/a_b']) {
    assert.equal(define(draft({ context: { ...context, ref } })).context.ref, ref);
  }
  for (const path of ['1.0', 'null', 'contexts/@team/a+b']) {
    assert.equal(define(draft({ context: { ...context, path } })).context.path, path);
  }
});

test('what is not taken over is only counted', () => {
  // v1.31.0 drops this field of an older release whatever its value is.
  for (const deploymentWatch of [true, false, 'synthetic', null]) {
    const result = draft({ context, deploymentWatch, tickets: [{ synthetic: 1 }, 'synthetic'] });
    assert.deepEqual(result.omitted, { tickets: 2, composes: 0, deployment_watch: true });
    hides(JSON.stringify(result));
  }
});

test('one repository needs one permission, however it is written', () => {
  const result = draft({
    context: { repo: 'git@github.com:Example/web.git' },
    targets: [repo('example/web')],
  });
  assert.deepEqual(result.repositories, ['https://github.com/example/web']);
});

test('a registration is one line of YAML', () => {
  const url = 'https://github.com/example/project-context.git';
  assert.deepEqual(draftRegistration('stock', url), { name: 'stock', url, line: `stock: ${url}` });
  assert.equal(draftRegistration('1.0', url).line, `"1.0": ${url}`);
  for (const [name, address, expected] of [
    ['synthetic name', url, /登録名は/],
    ['', url, /登録名は/],
    ['stock', 'https://synthetic@github.com/a/b', /認証情報/],
    ['stock', '/srv/synthetic', /手元のパス/],
  ] as const) {
    assert.throws(
      () => draftRegistration(name, address),
      (error: Error) => {
        assert.match(error.message, expected);
        hides(error.message);
        return true;
      },
    );
  }
});
