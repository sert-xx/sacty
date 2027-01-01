import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProjectDefinition } from '@sacty/contracts/project';

import { definitionDigest, definitionFileError, readDefinition } from '../src/definition.js';
import type { DefinitionReading, UsableDefinition } from '../src/definition.js';

const project = 'version: 1\nname: 在庫管理\ncontext: {format: sacty-v1, path: .}\n';
const url = 'https://github.com/example/warehouse.git';

function read(projectText?: string, repositoriesText?: string): DefinitionReading {
  const bytes = (text: string | undefined) => (text === undefined ? undefined : Buffer.from(text));
  return readDefinition('sacty', { project: bytes(projectText), repositories: bytes(repositoriesText) });
}

function usable(projectText?: string, repositoriesText?: string): UsableDefinition {
  const reading = read(projectText, repositoriesText);
  assert.ok(reading.definition, reading.fault?.message);
  return reading;
}

const define = (projectText?: string, repositoriesText?: string): ProjectDefinition =>
  usable(projectText, repositoriesText).definition;

/** Nothing that was written may appear, since it could be a secret. */
function refuses(projectText: string, expected: RegExp, repositoriesText?: string): void {
  const { fault } = read(projectText, repositoriesText);
  assert.equal(fault?.code, 'invalid', projectText);
  assert.match(fault.message, expected);
  assert.match(fault.message, /プロジェクトの編集者/);
  assert.ok(!fault.message.includes('synthetic'), fault.message);
}

function targetFault(fields: string): string {
  const { targets, faults } = define(
    project,
    `repositories:\n  web: {${fields}}\n  other: {repository: "https://github.com/example/other"}\n`,
  );
  assert.deepEqual(Object.keys(targets), ['other'], fields);
  const message = faults?.['web']?.message ?? '';
  assert.ok(!message.includes('synthetic'), message);
  return message;
}

test('both files give one definition', () => {
  const reading = usable(
    project,
    `repositories:
  web:
    repository: ${url}
    branch: main
    environments: [nodejs, nodejs-playwright]
    allowed_paths: [src, test]
    checks: [[node, --test], [node, 1.0]]
`,
  );
  assert.deepEqual(reading.definition, {
    name: '在庫管理',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {
      web: {
        repository: url,
        branch: 'main',
        environments: ['nodejs', 'nodejs-playwright'],
        allowed_paths: ['src', 'test'],
        checks: [
          ['node', '--test'],
          ['node', '1.0'],
        ],
      },
    },
  });
  assert.equal(reading.declared, true);
  assert.deepEqual(reading.warnings, []);
});

test('guidance can come from another repository in either format', () => {
  const { context, base_environment } = define(`version: 1
name: app
context: {format: kouba, repo: "git@git.example.org:team/rules.git", ref: v1.2, path: contexts/team}
base_environment: docs
`);
  assert.deepEqual(context, {
    format: 'kouba',
    repo: 'git@git.example.org:team/rules.git',
    ref: 'v1.2',
    path: 'contexts/team',
  });
  assert.equal(base_environment, 'docs');
});

test('a repository with only guidance can be read, but has no targets', () => {
  const guidance = usable();
  assert.equal(guidance.declared, false);
  assert.deepEqual(guidance.definition, {
    name: 'sacty',
    context: { format: 'sacty-v1', path: '.' },
    base_environment: 'sacty-base',
    targets: {},
  });
  assert.deepEqual(guidance.warnings, []);

  // Without the first file, the second one can belong to another program.
  const other = usable(undefined, 'synthetic: [');
  assert.deepEqual(other.definition, guidance.definition);
  assert.equal(other.warnings.length, 1);
  assert.match(other.warnings[0] ?? '', /対象は使いません/);
});

test('a project needs no targets', () => {
  assert.deepEqual(define(project).targets, {});
  assert.deepEqual(define(project, 'repositories: {}\n').targets, {});
});

test('the digest covers the bytes of both files and their absence', () => {
  const none = 'repositories: {}\n';
  const digests = [
    usable(),
    usable(undefined, none),
    usable(project),
    usable(project, none),
    usable(`${project}# comment\n`, none),
  ].map((reading) => reading.digest);
  assert.equal(new Set(digests).size, digests.length);
  assert.equal(usable(project, none).digest, digests[3]);
});

test('an error in the project file stops the whole project', () => {
  for (const [text, expected] of [
    ['', /内容がありません/],
    ['name: app\n', /version には 1/],
    [project.replace('1', '2'), /version には 1/],
    [project.replace('1', '"1"'), /version には整数/],
    [project.replace('在庫管理', ''), /name の値がありません/],
    [project.replace('在庫管理', 'a'.repeat(81)), /80文字以内/],
    ['version: 1\nname: app\n', /context\.format/],
    ['version: 1\nname: app\ncontext:\n', /context の値がありません/],
    ['version: 1\nname: app\ncontext: {path: .}\n', /context\.format/],
    [project.replace('sacty-v1', 'synthetic'), /context\.format には sacty-v1、kouba/],
    [project.replace('path: .', 'path: ../synthetic'), /context\.path/],
    [project.replace('path: .', 'path: /srv/synthetic'), /context\.path/],
    [project.replace('path: .', 'path: ""'), /context\.path の値がありません/],
    [project.replace('path: .', 'ref: main'), /context\.repo と一緒に/],
    [project.replace('path: .', 'repo: /srv/synthetic'), /context\.repo: .*手元のパス/],
    [project.replace('path: .', 'repo: "https://synthetic@github.com/a/b"'), /context\.repo: .*認証情報/],
    [`${project}base_environment: "synthetic name"\n`, /base_environment/],
    [`${project}base_environment:\n`, /base_environment の値がありません/],
    [`${project}model: synthetic\n`, /model は未定義の項目/],
    [`${project}secret: {token: synthetic}\n`, /secret は未定義の項目/],
    [`${project}name: synthetic\n`, /重複した項目/],
  ] as const) {
    refuses(text, expected);
  }
  for (const ref of ['refs/heads/main', 'HEAD', 'a'.repeat(40), '-option', 'a..b']) {
    refuses(
      project.replace('path: .', `repo: "${url}", ref: "${ref}"`),
      /context\.ref にはブランチ名またはタグ名/,
    );
  }
});

test('a targets file that cannot be understood as a whole stops the project', () => {
  for (const [text, expected] of [
    ['', /内容がありません/],
    ['repositories:\n', /repositories の値がありません/],
    ['repositories: [synthetic]\n', /項目の集まり/],
    ['repositories: {web: {}, web: {}}\n', /重複した項目/],
    [`web: {repository: "${url}"}\n`, /web は未定義の項目/],
    ['repositories: [synthetic', /YAML の構文/],
  ] as const) {
    refuses(project, expected, text);
  }
});

test('files must be small and UTF-8', () => {
  for (const [data, expected] of [
    [Uint8Array.of(0xff, 0xfe), /UTF-8/],
    [Buffer.alloc(512 * 1024 + 1, '#'), /512 KiB/],
  ] as const) {
    const { fault } = readDefinition('sacty', { project: data, repositories: undefined });
    assert.match(fault?.message ?? '', expected);
  }
});

test('a version is identified and each file is judged even if the definition cannot be used', () => {
  const files = { project: Buffer.from('version: 2\n'), repositories: Buffer.from('repositories: {}\n') };
  const { digest } = usable(project, 'repositories: {}\n');
  assert.equal(definitionDigest({ ...files, project: Buffer.from(project) }), digest);
  const versions = [files, { ...files, repositories: undefined }, { ...files, repositories: Buffer.alloc(0) }];
  assert.equal(new Set(versions.map(definitionDigest)).size, versions.length);

  assert.match(definitionFileError('project', files.project) ?? '', /^version には 1 を指定してください$/);
  assert.equal(definitionFileError('repositories', files.repositories), undefined);
  // An error in one target only stops that target, so the file itself can be read.
  assert.equal(definitionFileError('repositories', Buffer.from('repositories: {web: {}}\n')), undefined);
});

test('an error in one target leaves the other ones usable', () => {
  const repository = `repository: "${url}"`;
  for (const [fields, expected] of [
    ['branch: main', /repositories\.web\.repository に/],
    ['repository: "https://synthetic@github.com/a/b"', /web\.repository: .*認証情報/],
    ['repository: ./synthetic', /web\.repository: .*手元のパス/],
    [`${repository}, branch: `, /web\.branch の値がありません/],
    [`${repository}, branch: refs/heads/main`, /web\.branch には/],
    [`${repository}, environments: []`, /web\.environments には1〜64件/],
    [`${repository}, environments: `, /web\.environments の値がありません/],
    [`${repository}, environments: [nodejs, nodejs]`, /web\.environments に同じ指定/],
    [`${repository}, environments: ["synthetic:latest"]`, /web\.environments には運用者/],
    [`${repository}, source_paths: `, /web\.source_paths の値がありません/],
    [`${repository}, source_paths: []`, /web\.source_paths には1〜64件/],
    [`${repository}, source_paths: [src, src]`, /web\.source_paths に同じ指定/],
    [`${repository}, source_paths: [../synthetic]`, /web\.source_paths には/],
    [`${repository}, source_paths: ["src/*.ts"]`, /web\.source_paths には/],
    [`${repository}, source_paths: [src, .env]`, /web\.source_paths には/],
    [`${repository}, source_paths: [src, .sacty]`, /web\.source_paths には/],
    [`${repository}, source_paths: [src], allowed_paths: [src, src2]`, /source_paths の範囲内/],
    [`${repository}, source_paths: [src, .github/workflows/ci.yml]`, /変更してよい範囲を allowed_paths に/],
    [`${repository}, allowed_paths: []`, /web\.allowed_paths には1〜64件/],
    [`${repository}, allowed_paths: [src, src]`, /web\.allowed_paths に同じ指定/],
    [`${repository}, allowed_paths: [../synthetic]`, /web\.allowed_paths には/],
    [`${repository}, allowed_paths: ["src/*.ts"]`, /web\.allowed_paths には/],
    [`${repository}, allowed_paths: [.github/workflows/ci.yml]`, /web\.allowed_paths には/],
    [`${repository}, allowed_paths: [.env]`, /web\.allowed_paths には/],
    [`${repository}, checks: []`, /web\.checks には1〜8件/],
    [`${repository}, checks: [[]]`, /web\.checks\[1\] には1〜64件/],
    [`${repository}, checks: ["node --test"]`, /web\.checks\[1\] には一覧/],
    [`${repository}, checks: [[node, --test], [node, --test]]`, /web\.checks に同じ指定/],
    [`${repository}, checks: [["", synthetic]]`, /web\.checks: 検証コマンドが不正/],
    [`${repository}, image: synthetic`, /web\.image は未定義の項目/],
    [`${repository}, path: /srv/synthetic`, /web\.path は未定義の項目/],
    // The guides tell editors that only a project in the settings can have these.
    [`${repository}, comparison: {}`, /web\.comparison は未定義の項目/],
    [`${repository}, inspections: []`, /web\.inspections は未定義の項目/],
    [`${repository}, pages: {}`, /web\.pages は未定義の項目/],
  ] as const) {
    assert.match(targetFault(fields), expected);
  }
});

test('an invalid name is counted without repeating it', () => {
  const { targets, faults = {} } = define(
    project,
    `repositories:\n  constructor: {repository: "${url}"}\n  synthetic name: {repository: "${url}"}\n`,
  );
  assert.deepEqual(Object.keys(targets), ['constructor']);
  assert.deepEqual(Object.keys(faults), ['（2件目）']);
  assert.ok(!JSON.stringify(faults).includes('synthetic'));
});

test('targets of one repository must differ in the branch or the paths', () => {
  const { targets, faults = {} } = define(
    project,
    `repositories:
  a: {repository: "${url}", allowed_paths: [web, shared]}
  b: {repository: "git@github.com:Example/warehouse.git", allowed_paths: [shared, web], environments: [java]}
  api: {repository: "${url}", allowed_paths: [api]}
  next: {repository: "${url}", allowed_paths: [api], branch: next}
  all: {repository: "${url}"}
`,
  );
  assert.deepEqual(Object.keys(targets), ['api', 'next', 'all']);
  assert.deepEqual(Object.keys(faults), ['a', 'b']);
  for (const { code, message } of Object.values(faults)) {
    assert.equal(code, 'ambiguous');
    assert.match(message, /a、b は同じリポジトリ/);
  }
});

test('source paths tell targets apart, and stand for the paths to change if those are omitted', () => {
  const { targets, faults = {} } = define(
    project,
    `repositories:
  a: {repository: "${url}", source_paths: [lib, docs]}
  b: {repository: "${url}", source_paths: [docs, lib], allowed_paths: [lib, docs]}
  ci: {repository: "${url}", source_paths: [lib, .github/workflows/ci.yml], allowed_paths: [lib]}
  lib: {repository: "${url}", allowed_paths: [lib]}
`,
  );
  assert.deepEqual(Object.keys(faults), ['a', 'b']);
  assert.match(faults.a.message, /取得範囲.*source_paths/);
  // The definition keeps what was written. The omitted list is filled in for the work.
  assert.deepEqual(targets, {
    ci: { repository: url, source_paths: ['lib', '.github/workflows/ci.yml'], allowed_paths: ['lib'] },
    lib: { repository: url, allowed_paths: ['lib'] },
  });
});

test('a Git definition can select names only', () => {
  const selected = define(
    project + 'pages: [guide, operator]\n',
    `repositories: {web: {repository: "${url}", features: qa}}\n`,
  );
  assert.deepEqual(selected.pages, ['guide', 'operator']);
  assert.equal(selected.targets.web.features, 'qa');
  for (const invalid of ['[guide, guide]', '[https://elsewhere.test]', '{guide: {secret: synthetic}}']) {
    refuses(project + 'pages: ' + invalid, /pages/);
  }
  const bad = define(project, `repositories: {web: {repository: "${url}", features: {command: [sh]}}}\n`);
  assert.equal(bad.faults?.web.code, 'invalid');
});

test('an unavailable target in a combined check does not break individual targets or unrelated checks', () => {
  const data = define(
    project,
    `repositories:
  stock: {repository: "${url}", branch: main, environments: [node]}
  web: {repository: "https://github.com/example/web.git", branch: main, environments: [node]}
  bad: {branch: invalid}
combinations:
  good: {targets: [stock,web], environment: node, checks: [[node, web/pair.js]]}
  broken: {targets: [stock,bad], environment: node, checks: [[node, bad/check.js]]}
`,
  );
  assert.deepEqual(Object.keys(data.targets), ['stock', 'web']);
  assert.equal(data.combinations?.good?.required, true);
  assert.ok(data.faults?.bad);
  assert.deepEqual(
    data.combination_faults?.map((f) => f.targets),
    [['stock', 'bad']],
  );
});
