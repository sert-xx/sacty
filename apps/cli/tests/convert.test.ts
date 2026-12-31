import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { describeFailure } from '@sacty/application/errors';

import { directory, includes, output, refused, start } from './support.js';

const url = 'https://github.com/example/project-context.git';

const exported = (project: object = {}) =>
  JSON.stringify({
    sacty: 'project',
    version: 5,
    project: {
      name: '在庫管理',
      targets: [
        { scope: 'org', target: 'https://github.com/example-team' },
        { scope: 'repo', target: 'https://github.com/example/warehouse', image: 'java' },
      ],
      context: { repo: 'https://github.com/example/team-context', ref: 'main', path: 'contexts/stock' },
      tickets: [{ platform: 'synthetic', service: 'jira-cloud', keys: ['SYNTHETIC'] }],
      ...project,
    },
  });

/** Checks what a person reads and in which order. Spaces and line breaks may change. */
function reads(text: string, parts: readonly string[]): void {
  const plain = (part: string) => part.replace(/\s/g, '');
  let rest = plain(text);
  for (const part of parts) {
    const place = rest.indexOf(plain(part));
    assert.ok(place >= 0, `missing or too early: ${part}\n${text}`);
    rest = rest.slice(place + plain(part).length);
  }
}

test('the draft starts with the decisions and ends with the next steps', async () => {
  const args = ['convert-v1', '-name', 'stock', '-url', url];
  const text = await output(args, {}, { input: exported() });
  reads(text, [
    '保存も登録もしていません',
    '決めること（2 件）',
    'https://github.com/example-team の下の',
    'warehouse は、v1.31.0 で使うイメージを指定していました',
    '移していない項目',
    'チケットの取り込み先 1 件',
    '# sacty.project.yaml',
    'name: 在庫管理',
    '# repositories.yaml',
    'repository: https://github.com/example/warehouse',
    `stock: ${url}`,
    '運用者の許可が必要な Git',
    'https://github.com/example/team-context',
    'https://github.com/example/warehouse',
    '次の操作',
    '「決めること」を人が決め',
    '直接 push せず、PR で承認を受けて',
    'projects stock で',
  ]);
  assert.doesNotMatch(text, /synthetic|java/i);

  // These lines are copied into files, so their layout does matter.
  const { files } = JSON.parse(await output(['-json', ...args], {}, { input: exported() }));
  includes(text, [`\n${files.project}`, `\n${files.repositories}`, `\n  stock: ${url}\n`]);

  const unnamed = await output(['convert-v1'], {}, { input: exported() });
  assert.ok(!unnamed.includes('登録ファイルの projects の下'));
  assert.match(unnamed, /-name と -url を付けてもう一度実行/);
});

test('without the project file, the reason stands in its place', async () => {
  const input = exported({ context: { repo: '/srv/synthetic' } });
  const text = await output(['convert-v1'], {}, { input });
  reads(text, [
    '【先に決める】規約が手元',
    '# sacty.project.yaml',
    '決まるまで出しません',
    '# repositories.yaml',
    '次の操作',
    'sacty.project.yaml は、自分で書くか',
  ]);
  assert.doesNotMatch(text, /synthetic|version: 1/i);
});

test('a draft without open decisions still has to be checked by a person', async () => {
  const input = exported({ targets: [{ scope: 'repo', target: 'https://github.com/example/warehouse' }] });
  const text = await output(['convert-v1'], {}, { input });
  assert.doesNotMatch(text, /決めること/);
  // The files come after the note, because nothing in them shows that a check can be missing.
  reads(text, [
    '注意',
    '検証（checks）は入れていません',
    'PR にする前に',
    '書かなくても依頼できます',
    '# repositories.yaml',
    '次の操作',
    '「注意」に沿って、案の内容を人が確かめる',
    'PR で承認を受けて',
  ]);
});

test('other programs get the same draft as JSON', async () => {
  const args = ['-json', 'convert-v1', '-name=stock', `-url=${url}`];
  const draft = JSON.parse(await output(args, {}, { input: exported() }));
  assert.deepEqual(Object.keys(draft), ['files', 'open', 'notes', 'omitted', 'repositories', 'registration']);
  assert.deepEqual(draft.registration, { name: 'stock', url, line: `stock: ${url}` });
  assert.deepEqual(draft.omitted, { tickets: 1, composes: 0, deployment_watch: false });
  const plain = JSON.parse(await output(['-json', 'convert-v1'], {}, { input: exported() }));
  assert.ok(!('registration' in plain));
});

test('the export stays here, even if a server is selected', async (t) => {
  const home = await directory(t);
  const env = {
    HOME: home,
    SACTY_CONFIG: join(home, 'missing.yaml'),
    SACTY_V2_STATE: join(home, 'state'),
    SACTY_V2_SERVER: 'https://service.invalid',
  };
  const remote = ['-server', 'http://127.0.0.1:9', '-access-ref', 'env:SACTY_TEST_UNSET'];
  for (const globals of [[], remote, ['-config', join(home, 'missing.yaml')]]) {
    const started = start([...globals, 'convert-v1'], {}, { env, input: exported() });
    await started.done;
    assert.match(started.output, /設定案を作りました/);
    assert.deepEqual([started.opened.length, started.launched.length], [0, 0]);
  }
  assert.deepEqual(await readdir(home), []);
});

test('a refused export gives its reason, but neither its content nor a partial draft', async () => {
  for (const [input, expected] of [
    ['', /JSONの形式/],
    ['{"synthetic": "synthetic"}', /エクスポートしたプロジェクトではありません/],
    [exported({ synthetic_token: 'synthetic' }), /エクスポートしない項目/],
    [exported().replace('"version":5', '"version":4'), /版 5 のファイルだけ/],
  ] as const) {
    const started = start(['convert-v1'], {}, { input });
    await assert.rejects(started.done, (error) => {
      const { kind, message } = describeFailure(error);
      assert.equal(kind, 'invalid');
      assert.match(message, expected);
      assert.doesNotMatch(message, /synthetic/i);
      return true;
    });
    assert.equal(started.output, '');
  }
});

test('a registration needs a valid name and URL together', async () => {
  for (const [args, expected] of [
    [['-name', 'stock'], /一緒に指定/],
    [['-url', url], /一緒に指定/],
    [['-name', '', '-url', url], /-name には/],
    [['-name', 'a', '-name', 'b', '-url', url], /-name には/],
    [['-name', '在庫', '-url', url], /登録名は/],
    [['-name', 'stock', '-url', 'https://token@github.com/a/b'], /認証情報は書けません/],
    [['export.json'], /余分な引数/],
  ] as const) {
    const started = start(['convert-v1', ...args], {}, { input: exported() });
    await refused(started.done, expected, args.join(' '));
    assert.equal(started.output, '');
  }
  assert.match(await output(['convert-v1', '-help']), /^convert-v1 \[-name[^]*PR で承認/);
});
