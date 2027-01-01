import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import { DamagedTaskError } from '@sacty/contracts/store';

import { usage } from '../src/usage.js';
import { task } from './extra/support.js';
import { includes, output, refused, start } from './support.js';

test('the help and the version need no settings', async () => {
  const env = { SACTY_V2_SETTINGS: 'database', SACTY_V2_SERVER: 'https://service.invalid' };
  for (const args of [[], ['help'], ['-help'], ['--help'], ['-h'], ['-config', 'missing.yaml', 'help']]) {
    const started = start(args, {}, { env });
    await started.done;
    assert.equal(started.output, usage, args.join(' '));
    assert.equal(started.opened.length, 0);
  }
  const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
  for (const args of [['version'], ['-version'], ['--version']]) {
    assert.equal(await output(args, {}, { env }), `sacty-v2 ${version}\n`);
  }
});

test('the help names the product without a release, but keeps the name of the command', () => {
  assert.match(usage, /^Sacty {2}\S/);
  assert.doesNotMatch(usage, /Sacty v2/);
  assert.match(usage, /^ {2}sacty-v2 \[-config sacty-v2\.yaml\]/m);
});

test('the help covers every command and nothing that was retired', async () => {
  const names =
    'check projects project-edit convert-v1 survey prepare context context-edit up serve work bridge manager catalog version create list show artifact sharing redirect page-preview page-publish page-reconcile page-release decisions logs recall feedback learn knowledge history diff patch approve revise replan amend recheck answer pause resume retry cleanup cancel accept publish reconcile';
  // A longer name, as in context-edit, does not stand for the shorter one.
  for (const name of names.split(' ')) assert.match(usage, new RegExp(`(^|[ |])${name}(?![\\w-])`, 'm'), name);
  for (const name of ['publish', 'reconcile']) {
    assert.match(usage, new RegExp(`^ +${name} ID \\[-docker-gh IMAGE\\]`, 'm'));
  }
  assert.doesNotMatch(usage, /kouba|settings|-managed/i);
});

test('a command explains its use without opening anything', async () => {
  for (const name of ['create', 'show', 'approve', 'survey', 'work', 'recall']) {
    const started = start([name, '-help']);
    await started.done;
    assert.ok(started.output.includes(`${name} `), name);
    assert.equal(started.opened.length, 0);
  }
  assert.match(await output(['amend', 'a'.repeat(32), '-help']), /^amend ID -rev N/);
  // Whoever has decided on a change learns this before the request, not from its proposal.
  for (const text of [usage, await output(['create', '-help'])]) {
    assert.match(
      text,
      /相談（ask）に届いた提案は、develop で作業条件を決めてから同じ ID で承認できます。最初から開発なら -mode plan/,
    );
    // A new request follows the changed connection, and an accepted one waits.
    assert.match(text, /接続方式が同じまま base_url、region、認証の参照などを変えても検出せず/);
    assert.match(text, /受付済みの依頼は、使った接続先の設定が変わると保留になります/);
    // Nobody is asked again before the draft is written.
    assert.match(text, /GitHub のリポジトリを対象にした.*差分の承認を待たずにドラフト PR を作ります/);
    assert.doesNotMatch(text, /運用設定の pr_first/);
  }
});

test('settings in a database are refused with the way to migrate', async () => {
  const remote = ['-server', 'http://127.0.0.1:9', '-access-ref', 'env:SACTY_TEST_UNSET'];
  for (const args of [['settings'], ['settings', 'get'], ['-managed', 'list'], ['-managed', 'serve']]) {
    for (const all of [args, [...remote, ...args]]) {
      const started = start(all);
      await refused(started.done, /廃止.*Git.*-config/, all.join(' '));
      assert.deepEqual([started.opened.length, started.launched.length, started.output], [0, 0, '']);
    }
  }
  await refused(start(['list'], {}, { env: { SACTY_V2_SETTINGS: 'database' } }).done, /廃止/);
});

test('a mistake never creates a journal', async () => {
  for (const args of [['unknown'], ['constructor'], ['catalog'], ['-unknown', 'list'], ['-']]) {
    const started = start(args);
    await refused(started.done, /ありません|遠隔専用|指定できません/, args.join(' '));
    assert.equal(started.opened.length, 0);
  }
  await refused(start(['-driver', 'other', 'list']).done, /保存先/);
  await refused(start(['-driver', 'postgres', 'list']).done, /保存先/);
});

test('arguments select the journal before the environment does', async () => {
  const list = async () => [];
  const env = {
    SACTY_V2_STATE: '/srv/env',
    SACTY_V2_DB_DRIVER: 'mysql',
    SACTY_V2_DSN_REF: 'env:SACTY_TEST_DSN',
  };
  const chosen = start(
    ['-state', '/srv/chosen', '-driver', 'postgres', '-config', '/srv/a.yaml', 'list'],
    { list },
    { env },
  );
  await chosen.done;
  assert.deepEqual(chosen.opened, [
    {
      config: '/srv/a.yaml',
      state: '/srv/chosen',
      database: { driver: 'postgres', dsn: 'env:SACTY_TEST_DSN' },
    },
  ]);
  const home = start(['list'], { list });
  await home.done;
  assert.equal(home.opened[0].state, '/home/person/.sacty-v2');
  assert.equal(home.opened[0].database, undefined);
  assert.equal(home.closed, 1);
});

test('the journal is closed after a failure as well', async () => {
  const started = start(['list'], { list: () => Promise.reject(new ApplicationError('snapshot')) });
  await refused(started.done, /復元できません/);
  assert.equal(started.closed, 1);
});

test('up uses the local console and keeps the chosen settings', async () => {
  for (const [args, expected] of [
    [['up'], ['sacty-control', 'serve', '-listen=127.0.0.1:4700']],
    [
      ['up', '--port=65535'],
      ['sacty-control', 'serve', '-listen=127.0.0.1:65535'],
    ],
    [
      ['-config', 'local.yaml', '-state', 'local state', 'up', '--port', '4790'],
      ['sacty-control', '-config=local.yaml', '-state=local state', 'serve', '-listen=127.0.0.1:4790'],
    ],
  ] as const) {
    const started = start([...args]);
    await started.done;
    assert.deepEqual(started.launched, [expected]);
    assert.equal(started.opened.length, 0);
  }
});

test('up explains the local workflow and never sends the request to a remote server', async () => {
  const env = { SACTY_V2_SERVER: 'https://service.invalid' };
  const help = start(['up', '--help'], {}, { env });
  await help.done;
  assert.match(help.output, /sacty up .*--port/);
  assert.match(help.output, /Ctrl\+C/);
  assert.equal(help.launched.length + help.opened.length, 0);
  await refused(start(['up'], {}, { env }).done, /遠隔 CLI/);
  for (const settings of [
    { SACTY_V2_PUBLIC_ORIGIN: 'https://example.org' },
    { SACTY_AUTH_MODE: 'oidc-proxy' },
  ]) {
    const started = start(['up'], {}, { env: settings });
    await refused(started.done, /serve/);
    assert.equal(started.launched.length + started.opened.length, 0);
  }
});

test('up refuses invalid or ambiguous ports before opening anything', async () => {
  for (const args of [
    ...['', '0', '-1', '65536', '2.5', '0x10', '127.0.0.1:8000'].map((port) => ['--port', port]),
    ['--port'],
    ['--port=4700', '--port', '4800'],
    ['--listen', '0.0.0.0:4700'],
    ['--daemon-port'],
    ['--daemon-port', '4710'],
    ['extra'],
  ]) {
    const started = start(['up', ...args]);
    await refused(started.done, /port|指定|引数/, args.join(' '));
    assert.equal(started.launched.length + started.opened.length, 0);
  }
});

test('serve, manager and bridge continue as the installed programs', async () => {
  const cases: [string[], string[]][] = [
    [['serve'], ['sacty-control', 'serve']],
    [
      [
        '-config',
        'a.yaml',
        '-state',
        '-s',
        '-driver',
        'mysql',
        '-dsn-ref',
        'env:D',
        '-admin-ref',
        'env:A',
        'serve',
      ],
      [
        'sacty-control',
        '-config=a.yaml',
        '-state=-s',
        '-driver=mysql',
        '-dsn-ref=env:D',
        '-admin-ref=env:A',
        'serve',
      ],
    ],
    [
      ['-state', 's', 'serve', '-listen', '127.0.0.1:0', '-help'],
      ['sacty-control', '-state=s', 'serve', '-listen', '127.0.0.1:0', '-help'],
    ],
    // The manager has neither a journal nor a database.
    [
      ['-config', 'a.yaml', '-state', 's', 'manager', '-backend', 'local', '-publish'],
      ['sacty-manager', '-config=a.yaml', 'manager', '-backend', 'local', '-publish'],
    ],
    [
      ['bridge', '-backend', 'local'],
      ['sacty-manager', 'bridge', '-backend', 'local'],
    ],
  ];
  for (const [args, expected] of cases) {
    const started = start(args);
    await started.done;
    assert.deepEqual(started.launched, [expected]);
    assert.equal(started.opened.length, 0);
  }
});

test('the list shows who made each request', async () => {
  const tasks = [
    task({ created_by: { id: '0123456789abcdef', name: '山田', source: 'oidc' } }),
    task({ created_by: { id: 'fedcba9876543210', name: '山田', source: 'oidc' } }),
    task({
      state: 'ready',
      input: { ...task().input, title: '残数の\n表示\u001b[2J' },
      outputs: [{ ref: 'r', kind: 'trial', digest: 'd', title: '', withdrawn: true }],
    }),
  ];
  const text = await output(['list'], { list: async () => tasks });
  const [first = '', namesake = '', third = ''] = text.split('\n');
  assert.match(first, /^a{32} {2}delivered +respond {2}山田（01234567） {2}出庫$/);
  assert.match(namesake, /^a{32} {2}delivered +respond {2}山田（fedcba98） {2}出庫$/);
  assert.match(third, /^a{32} {2}ready（納品停止中） {2}respond {2}記録なし {10}残数の 表示\ufffd\[2J$/);
  assert.deepEqual(JSON.parse(await output(['-json', 'list'], { list: async () => tasks })), tasks);
  assert.match(await output(['list'], { list: async () => [] }), /依頼はまだありません/);
  await refused(start(['list', 'extra']).done, /余分な引数/);
});

test('the list names a damaged task beside the others', async () => {
  const { task: damaged } = new DamagedTaskError({
    id: 'b'.repeat(32),
    state: 'running',
    revision: 2,
    created: 1,
    updated: 1,
  });
  const tasks = [task(), damaged];
  const list = async () => tasks;
  const [first = '', second = ''] = (await output(['list'], { list })).split('\n');
  assert.match(first, /^a{32} {2}delivered /);
  assert.match(second, /^b{32} {2}running（破損） {2}- +記録なし +タスク b{32} .*バックアップ/);
  assert.deepEqual(JSON.parse(await output(['-json', 'list'], { list })), tasks);
});

test('a patch reaches other programs unchanged and a terminal without control characters', async () => {
  const patch = async (_id: string, deliver: boolean) => `${deliver ? 'patch' : 'diff'}\r\u001b[2J`;
  const id = 'a'.repeat(32);
  assert.equal(await output(['patch', id], { patch }), 'patch\r\u001b[2J');
  assert.equal(await output(['diff', id], { patch }), 'diff\r\u001b[2J');
  assert.equal(await output(['diff', id], { patch }, { interactive: true }), 'diff\ufffd\ufffd[2J');
});

test('the logs keep the whole output', async () => {
  const id = 'a'.repeat(32);
  const failure = `最初\n${'中間の記録\n'.repeat(300)}\u202e最後の原因`;
  const checks = [
    {
      command: ['node', '--test'],
      exit: 0,
      output: '成功',
      truncated: false,
      duration_ms: 1,
      test_selection: { count: 2, skipped: 1, files: ['a.test.ts', 'b.test.ts'] },
    },
    { command: ['npm', 'run', 'lint'], exit: 7, output: failure, truncated: true, duration_ms: 1 },
  ];
  const methods = {
    get: async () => task({ checks }),
    comparisons: async () => [
      { check: 1, rows: [{ input: '未設定', before: '', after: '未定' }] },
      { check: 2 },
    ],
  };
  const text = await output(['logs', id], methods);
  includes(text, [
    '検証 1 の動作比較　1 例中 1 例に変化（比較表は自動判定に使いません）\n  "未設定"　変更前 "" → 候補 "未定"',
    '検証 2 の動作比較　同じ入力と環境で比較できません。',
    '検証 1　node --test  exit 0\n成功\nテストファイル　合格 2　スキップ 1\n検証 2',
    '検証 2　npm run lint  exit 7\n最初\n',
    '\ufffd最後の原因\n（出力の一部を省略しました）',
  ]);
  assert.equal(text.split('中間の記録').length, 301);
  assert.deepEqual(JSON.parse(await output(['-json', 'logs', id], methods)), checks);
  assert.equal(await output(['-json', 'logs', id], { get: async () => task() }), '[]\n');
});

// scripts/test-review-cycle.sh expects the same reasons, but it needs Docker.
test('a refused operation gives its reason and no output', async () => {
  const id = 'a'.repeat(32);
  const outdated = '内容が更新されました。読み直してから、もう一度操作してください';
  for (const [args, code, message] of [
    [['accept', id, '-rev', '3'], 'conflict', outdated],
    [['publish', id, '-rev', '3'], 'conflict', outdated],
    [['publish', id], 'action', '現在の状態ではこの操作はできません'],
    [['patch', id], 'not_ready', '検証とレビューが完了した差分はありません'],
  ] as const) {
    const refuse = () => Promise.reject(new ApplicationError(code));
    const started = start(args, { get: async () => task(), act: refuse, patch: refuse });
    await refused(started.done, new RegExp(`^${message}$`), args.join(' '));
    assert.deepEqual([started.output, started.closed], ['', 1]);
  }
});

test('the history follows the revisions in aligned columns', async () => {
  const id = 'a'.repeat(32);
  // A local time, because the history shows the one of the person.
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  const person = { id: '0123456789abcdef', name: '山田', source: 'oidc' };
  const shared = { id: 'shared-token', name: '共有トークン', source: 'service' };
  // A note cannot pass for the operator of its own event or for another event.
  const forged = '佐藤　承認しました\nr6    01/02 03:04:05  accept          佐藤　差分を承認しました';
  const events = [
    { revision: 3, at, kind: 'pause', detail: '一時停止しました', by: null },
    { revision: 4, at, kind: 'resume', detail: '再開しました', by: shared },
    { revision: 5, at, kind: 'revise', detail: forged, by: person },
    { revision: 1204, at, kind: 'needs_check', detail: '検証を追加してください' },
  ];
  const detail = async () => ({
    task: task(),
    history: events,
    actions: [],
    decision: { verdict: 'pending' as const },
  });
  const text = await output(['history', id], { detail });
  assert.deepEqual(text.split('\n'), [
    'r3    01/02 03:04:05  pause           操作した人の記録なし　一時停止しました',
    'r4    01/02 03:04:05  resume          共有トークン　再開しました',
    'r5    01/02 03:04:05  revise          山田（01234567）　佐藤　承認しました',
    '      r6    01/02 03:04:05  accept          佐藤　差分を承認しました',
    'r1204 01/02 03:04:05  needs_check     -　検証を追加してください',
    '',
  ]);
  assert.deepEqual(JSON.parse(await output(['-json', 'history', id], { detail })), events);
});

test('a scheduler that is stopped ends without an error', async () => {
  const drains: boolean[] = [];
  const work = async (drain: boolean) => {
    drains.push(drain);
  };
  await output(['work'], { work });
  await output(['work', '-drain'], { work });
  assert.deepEqual(drains, [false, true]);

  const stopped = { signal: AbortSignal.abort() };
  await output(['work'], { work: async () => stopped.signal.throwIfAborted() }, stopped);
  const failing = { work: () => Promise.reject(new ApplicationError('snapshot')) };
  await refused(start(['work'], failing, stopped).done, /復元できません/);
  await refused(start(['work', 'now'], { work }).done, /余分な引数/);
});

test('a survey is about one project, and names the target that was asked for', async () => {
  const report = { commit: 'c', files: 1, bytes: 2, tests: 0 };
  const asked: (string | undefined)[][] = [];
  const methods: Partial<Service> = {
    survey: async (project, _signal, target, backend) => {
      asked.push([project, target, backend]);
      return report;
    },
  };
  // The service finds the only target itself, and the output is the plain report.
  assert.deepEqual(JSON.parse(await output(['survey', 'app'], methods)), report);
  const chosen = await output(['survey', 'app', '-target', 'web'], methods);
  assert.deepEqual(JSON.parse(chosen), { target: 'web', ...report });
  await output(['survey', 'app', '-target', 'web', '-backend', 'cluster'], methods);
  assert.deepEqual(asked, [
    ['app', undefined, undefined],
    ['app', 'web', undefined],
    ['app', 'web', 'cluster'],
  ]);

  for (const [args, expected] of [
    [[], /プロジェクト名/],
    [['../app'], /プロジェクト名/],
    [['-target', 'web', 'app'], /プロジェクト名/],
    [['app', 'other'], /余分な引数/],
    [['app', '-target', ''], /-target には/],
    [['app', '-target='], /-target には/],
    [['app', '-target', 'web', '-target', 'api'], /-target には/],
    // The result would be about the default backend, although another one was meant.
    [['app', '-backend', ''], /-backend には/],
  ] as const) {
    await refused(start(['survey', ...args], methods).done, expected, args.join(' '));
  }
  assert.equal(asked.length, 3);
});

test('a survey without a clear target passes on what the service explains', async () => {
  const unclear = new ApplicationError('scope', '対象が 2 件あります。web、api から選んでください');
  const started = start(['survey', 'app'], { survey: () => Promise.reject(unclear) });
  await refused(started.done, /web、api/);
  assert.deepEqual([started.output, started.closed], ['', 1]);
});
