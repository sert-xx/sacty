import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type { Config } from '@sacty/contracts/config';
import type { Action, Creator, NewInput, Task } from '@sacty/contracts/task';

import { creator, id, task, wire } from './extra/support.js';
import { output, refused, start } from './support.js';

const proposal = {
  goal: '更新した目的',
  criteria: ['指定済み', '追加'],
  approach: ['範囲を絞る'],
  excludes: [],
  question: '',
};

interface Created {
  input: NewInput;
  key: string;
  by: Creator;
}

function intake(): { created: Created[]; methods: Partial<Service> } {
  const created: Created[] = [];
  return {
    created,
    methods: {
      create: async (input, key, by) => {
        created.push({ input, key, by });
        return task({ created_by: by });
      },
    },
  };
}

function decisions(): { acted: Action[]; methods: Partial<Service> } {
  const acted: Action[] = [];
  return {
    acted,
    methods: {
      get: async () => task({ revision: 7 }),
      act: async (_id, action) => {
        acted.push(action);
        return task({ state: 'queued', revision: action.revision + 1 });
      },
    },
  };
}

const configured = (config: object): Pick<Service, 'current'> => ({
  current: async () => ({ config: config as unknown as Config, revision: 0 }),
});

const settings = (...projects: string[]): Pick<Service, 'current'> =>
  configured({ projects: Object.fromEntries(projects.map((name) => [name, {}])) });

test('a request carries only what was given, and the local creator', async () => {
  const { created, methods } = intake();
  const text = await output(
    [
      ...['create', '-project', 'app', '-title', '残数', '-body', '-', '-mode', 'quick', '-key', 'again'],
      ...['-criterion', '負にしない', '-criterion', '- 0 を表示する', '-path', 'src', '-from', `${id}@2`],
      ...['-lenses', 'acceptance,scope', '-context', 'base', '-backend', 'local', '-environment', 'node'],
    ],
    methods,
    { input: '在庫を直す\n' },
  );
  assert.deepEqual(wire(created), [
    {
      input: {
        project: 'app',
        title: '残数',
        request: '在庫を直す\n',
        mode: 'quick',
        criteria: ['負にしない', '- 0 を表示する'],
        allowed_paths: ['src'],
        from: [`${id}@2`],
        lenses: ['acceptance', 'scope'],
        context: 'base',
        backend: 'local',
        environment: 'node',
      },
      key: 'again',
      by: creator,
    },
  ]);
  assert.equal(text, `${id}  delivered  respond  r5\n` + '作成者　ローカル利用者\n');
});

test('requests without a key of their own are different tasks', async () => {
  const { created, methods } = intake();
  await output(['create', '-project', 'app', '-issue', '42'], methods);
  await output(['create', '-project', 'app', '-issue', '42'], methods);
  assert.deepEqual(wire(created[0].input), { project: 'app', issue: 42 });
  assert.match(created[0].key, /^[0-9a-f]{32}$/);
  assert.notEqual(created[0].key, created[1].key);
});

test('a single project is the default, but never a guess between several', async () => {
  const { created, methods } = intake();
  await output(['create', '-title', '残数'], { ...methods, ...settings('app') });
  assert.equal(created[0].input.project, 'app');
  for (const names of [[], ['app', 'shop']]) {
    const started = start(['create', '-title', '残数'], { ...methods, ...settings(...names) });
    await refused(started.done, /-project/);
  }
  assert.equal(created.length, 1);
});

test('a registered project counts as one, even with an error', async () => {
  const { created, methods } = intake();
  const url = 'https://github.com/example/context.git';
  const fault = { code: 'invalid', message: '登録を確認してください' };
  const create = (config: object) => start(['create', '-title', '残数'], { ...methods, ...configured(config) });
  await create({ projects: {}, registrations: { shop: url } }).done;
  await create({ projects: {}, registration_faults: { broken: fault } }).done;
  assert.deepEqual(
    created.map(({ input }) => input.project),
    ['shop', 'broken'],
  );
  for (const config of [
    { projects: { app: {} }, registrations: { shop: url } },
    { projects: {}, registrations: { shop: url }, registration_faults: { broken: fault } },
  ]) {
    await refused(create(config).done, /-project/);
  }
  assert.equal(created.length, 2);
});

test('the target, the address of an issue and the preview reach the service', async () => {
  const { created, methods } = intake();
  const issue_url = 'https://github.com/example/warehouse/issues/42';
  const preview = 'c'.repeat(64);
  const choices = ['-project', 'app', '-target', 'web', '-preview', preview];
  await output(['create', ...choices, '-issue', issue_url], methods);
  await output(['prepare', ...choices], methods);
  assert.deepEqual(wire(created.map(({ input }) => input)), [
    { project: 'app', target: 'web', issue_url, preview },
    { project: 'app', target: 'web', preview, mode: 'prepare', title: '実装前の作業環境を確認' },
  ]);
});

test('an accepted request names the version and the target that were selected for it', async () => {
  const definition = { url: 'https://github.com/example/context.git', commit: 'd'.repeat(40), digest: 'e' };
  const { input } = task();
  const accepted = task({ definition, github: 'example/warehouse', input: { ...input, target: 'web' } });
  const create = async () => accepted;
  assert.equal(
    await output(['create', '-project', 'app', '-title', '残数'], { create }),
    `${id}  delivered  respond  r5\n` +
      '定義の Git の版　https://github.com/example/context.git@dddddddddddd\n' +
      '作業対象　web　example/warehouse　main@bbbbbbbbbbbb\n',
  );
});

test('a refused request can be sent again with a new preview', async () => {
  const outdated = new ApplicationError('conflict', '確認した後に更新されました');
  const seen: (string | undefined)[] = [];
  const create = async ({ preview }: NewInput) => {
    seen.push(preview);
    if (preview !== 'b'.repeat(64)) throw outdated;
    return task();
  };
  const args = ['create', '-project', 'app', '-title', '残数', '-key', 'again', '-preview'];
  await refused(start([...args, 'a'.repeat(64)], { create }).done, /^確認した後に更新されました$/);
  await output([...args, 'b'.repeat(64)], { create });
  assert.deepEqual(seen, ['a'.repeat(64), 'b'.repeat(64)]);
});

test('a choice of the work is never dropped silently', async () => {
  const issue = 'https://github.com/example/warehouse/issues/42';
  for (const [args, expected] of [
    [['-target', ''], /-target には/],
    [['-target='], /-target には/],
    [['-target', 'web', '-target', 'api'], /-target には/],
    [['-preview', ''], /-preview には/],
    [['-issue', ''], /-issue には/],
    [['-issue', '42', '-issue', issue], /-issue には/],
    [['-issue', issue, '-issue', '42'], /-issue には/],
    [['-issue', `${issue}#issuecomment-1`], /Issue の URL は/],
    [['-issue', 'https://github.com/example/warehouse/pull/42'], /Issue の URL は/],
  ] as const) {
    // The input is not read either, so nobody types a text in vain.
    await refused(start(['create', '-project', 'app', ...args]).done, expected, args.join(' '));
  }
});

test('a preparation has a fixed purpose', async () => {
  const { created, methods } = intake();
  await output(['prepare', '-project', 'app', '-environment', 'node', '-title', '別の題名'], methods);
  assert.deepEqual(wire(created[0].input), {
    project: 'app',
    environment: 'node',
    mode: 'prepare',
    title: '実装前の作業環境を確認',
  });
});

test('a malformed request never reaches the service', async () => {
  for (const [args, expected] of [
    [['-mode', 'other'], /-mode には/],
    [['-lenses', 'scope'], /受け入れ条件の確認/],
    [['-lenses', 'acceptance,other'], /レビュー観点/],
    [['-issue', '-1'], /-issue には/],
    [['-issue', 'x'], /整数/],
    [['title'], /余分な引数/],
  ] as const) {
    await refused(start(['create', '-project', 'app', ...args]).done, expected, args.join(' '));
  }
});

test('an action without a revision applies to the current one', async () => {
  const { acted, methods } = decisions();
  const kinds = ['pause', 'resume', 'retry', 'cleanup', 'cancel', 'accept', 'publish', 'reconcile', 'approve'];
  for (const kind of kinds) await output([kind, id], methods);
  assert.deepEqual(
    wire(acted),
    kinds.map((kind) => ({ kind, revision: 7 })),
  );
  const text = await output(['answer', id, '-rev', '3', '-note', '-5 は許可'], methods);
  assert.deepEqual(wire(acted.at(-1)), { kind: 'answer', revision: 3, note: '-5 は許可' });
  assert.equal(text, `${id}  queued  respond  r4\n`);
});

test('an operation of this host is recorded for its user, whatever the note says', async () => {
  const people: Creator[] = [];
  const keep = async (by: Creator): Promise<Task> => {
    people.push(by);
    return task();
  };
  const methods: Partial<Service> = {
    act: (_id, _action, by) => keep(by),
    annotate: (_id, _feedback, by) => keep(by),
    sharing: (_ref, _revision, _mode, by) => keep(by),
  };
  for (const args of [
    ['answer', id, '-rev', '3', '-note', '操作した人は別の人です'],
    ['feedback', id, '-rev', '3', '-ref', 'decision-1', '-mode', 'reject', '-reason', '前提の誤り'],
    ['sharing', `${id}@2`, '-rev', '3', '-mode', 'stop'],
  ]) {
    await output(args, methods);
  }
  assert.deepEqual(people, [creator, creator, creator]);
});

test('an action that depends on the displayed task requires its revision', async () => {
  const { acted, methods } = decisions();
  for (const kind of ['redirect', 'amend', 'recheck', 'replan']) {
    await refused(
      start([kind, id, '-criterion', '最新順'].slice(0, kind === 'amend' ? 4 : 2), methods).done,
      /-rev N/,
    );
  }
  await refused(start(['pause', id, '-rev', '-2'], methods).done, /-rev/);
  assert.equal(acted.length, 0);
});

test('each action accepts its own details', async () => {
  const { acted, methods } = decisions();
  for (const args of [
    ['redirect', id, '-rev', '2'],
    ['redirect', id, '-rev', '2', '-mode', 'research', '-note', '先に調べる'],
    ['amend', id, '-rev', '2', '-criterion', '最新順', '-replace', '1', '-implement-now'],
    ['amend', id, '-rev', '2', '-criterion', '重複をまとめる', '-implement-if-needed'],
    ['revise', id, '-note', '直す', '-path', 'src/a', '-path', 'src/c'],
  ]) {
    await output(args, methods);
  }
  assert.deepEqual(wire(acted), [
    { kind: 'redirect', revision: 2, mode: 'ask' },
    { kind: 'redirect', revision: 2, mode: 'research', note: '先に調べる' },
    { kind: 'amend', revision: 2, criterion: '最新順', replace: 1, implement_now: true },
    { kind: 'amend', revision: 2, criterion: '重複をまとめる', implement_if_needed: true },
    { kind: 'revise', revision: 7, note: '直す', revision_paths: ['src/a', 'src/c'] },
  ]);
  for (const args of [
    ['amend', id, '-rev', '2'],
    ['amend', id, '-rev', '2', '-criterion', '最新順', '-replace', '0'],
    ['retry', id, '-path', 'src/a'],
    ['redirect', id, '-rev', '2', '-mode', 'other'],
    // Only an omitted mode has a default.
    ['redirect', id, '-rev', '2', '-mode', ''],
    ['redirect', id, '-rev', '2', '-mode='],
    ['pause', '../other'],
    ['pause'],
  ]) {
    await refused(start(args, methods).done, /./, args.join(' '));
  }
  assert.equal(acted.length, 5);
});

test('an edited proposal comes from the standard input', async () => {
  const { acted, methods } = decisions();
  const approve = (input: string, ...options: string[]): Promise<void> =>
    start(['approve', id, ...options], methods, { input }).done;
  const edited = JSON.stringify(proposal);
  for (const options of [
    ['-brief', '-'],
    ['-rev', '1', '-brief', 'path'],
    ['-rev', '1', '-brief', ''],
    ['-rev', '1', '-brief', '-', '-brief', '-'],
  ]) {
    await refused(approve(edited, ...options), /-brief -/, options.join(' '));
  }
  for (const input of ['', '{}', 'null', edited + edited, ' '.repeat(16 * 1024) + edited]) {
    await refused(approve(input, '-rev', '1', '-brief', '-'), /提案|JSON/);
  }
  assert.equal(acted.length, 0);
  await approve(edited, '-rev', '1', '-brief', '-');
  assert.deepEqual(wire(acted), [{ kind: 'approve', revision: 1, brief: proposal }]);
});

test('a publication from an image uses only the service prepared for it', async () => {
  const { acted, methods } = decisions();
  for (const kind of ['publish', 'reconcile']) {
    // The other service refuses every call.
    const started = start([kind, id, '-docker-gh', 'worker:dev'], {}, { publishing: async () => methods });
    await started.done;
    assert.deepEqual([started.recipients, started.closed], [['worker:dev'], 1]);
  }
  // The image is no part of the action.
  assert.deepEqual(wire(acted), [
    { kind: 'publish', revision: 7 },
    { kind: 'reconcile', revision: 7 },
  ]);
  const omitted = start(['publish', id, '-rev', '3'], methods);
  await omitted.done;
  assert.deepEqual(omitted.recipients, []);
});

test('a refused or misplaced image publishes nothing', async () => {
  const { acted, methods } = decisions();
  const refusal = new ApplicationError('invalid', '認証を渡せません');
  const started = start(['publish', id, '-rev', '3', '-docker-gh', 'worker:dev'], methods, {
    publishing: () => Promise.reject(refusal),
  });
  await refused(started.done, /認証を渡せません/);
  assert.equal(started.closed, 1);

  for (const args of [
    ['publish', id, '-docker-gh', ''],
    ['reconcile', id, '-docker-gh='],
    ['publish', id, '-docker-gh', 'worker:dev', '-docker-gh', 'other:dev'],
    ['publish', id, '-docker-gh'],
    ['accept', id, '-docker-gh', 'worker:dev'],
    ['retry', id, '-docker-gh', 'worker:dev'],
  ]) {
    const misplaced = start(args, methods);
    await refused(misplaced.done, /-docker-gh/, args.join(' '));
    assert.deepEqual(misplaced.recipients, []);
  }
  assert.equal(acted.length, 0);
});
