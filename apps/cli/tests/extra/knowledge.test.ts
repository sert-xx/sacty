import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type { ContextChange, Creator, KnowledgePreview } from '@sacty/contracts/task';

import { runExtra } from '../../src/extra.js';
import { creator, id, only, run, task, wire } from './support.js';

const change: ContextChange = {
  preview: 'preview-digest',
  base: 'b'.repeat(40),
  path: 'knowledge/ui.md',
  diff: '+決定',
  policy: 'pull_request',
  digest: 'd'.repeat(64),
  applies: ['base', 'team'],
};
const preview: KnowledgePreview = {
  ...change,
  edition: 'edition',
  source: `${id}@4`,
  ref: 'decision-1',
  repository: 'example/rules',
  branch: 'knowledge/ui',
  assignment: '原文\u202e',
  evidence: [{ source: 'src/a.ts', line: 3, quote: '引用', fact: '事実' }],
  unknowns: ['影響範囲'],
};
const edit = ['context-edit', '-name', 'base', '-layer', 'app', '-commit', 'b'.repeat(40), '-file', 'rules.md'];
const lesson = ['learn', id, '-rev', '5', '-ref', 'check-1'];

interface Lesson {
  source: string;
  request: unknown;
  key: string;
  by: Creator;
}

function lessons(): { calls: Lesson[]; learn: Service['learn'] } {
  const calls: Lesson[] = [];
  return {
    calls,
    learn: async (source, request, key, by) => {
      calls.push({ source, request: wire(request), key, by });
      return task({ id: 'e'.repeat(32), state: 'queued', revision: 1, created_by: by });
    },
  };
}

test('learn starts a task in the name of the established creator', async () => {
  const { calls, learn } = lessons();
  const { output } = await run({ learn }, [...lesson, '-key', 'again']);
  await run({ learn }, [...lesson, '-note', '-1 は対象外', '-key', 'other']);
  assert.deepEqual(calls, [
    { source: id, request: { revision: 5, ref: 'check-1' }, key: 'again', by: creator },
    { source: id, request: { revision: 5, ref: 'check-1', note: '-1 は対象外' }, key: 'other', by: creator },
  ]);
  assert.equal(output, `${'e'.repeat(32)}  queued  respond  r1\n作成者\u3000ローカル利用者\n`);
});

test('only a given key repeats a lesson', async () => {
  const { calls, learn } = lessons();
  for (const key of [[], [], ['-key', 'again'], ['-key', 'again']]) await run({ learn }, [...lesson, ...key]);
  const [first, second, ...repeated] = calls.map(({ key }) => key);
  assert.match(first, /^[0-9a-f]{32}$/);
  assert.match(second, /^[0-9a-f]{32}$/);
  assert.notEqual(first, second);
  assert.deepEqual(repeated, ['again', 'again']);

  // An empty variable of a script would otherwise start another task on every attempt.
  for (const key of [['-key', ''], ['-key='], ['-key', ' ']]) {
    await assert.rejects(
      run({}, [...lesson, ...key]),
      (error: unknown) => isApplicationError(error, 'invalid') && error.message.includes('-key'),
    );
  }
});

test('a proposal is shown before anything is sent to Git', async () => {
  const requests: unknown[] = [];
  const proposeKnowledge = (source: string, request: unknown) => {
    requests.push([source, wire(request)]);
    return Promise.resolve(preview);
  };
  const args = ['knowledge', id, '-rev', '5', '-layer', 'app', '-name', 'ui'];
  const { output } = await run({ proposeKnowledge }, args);
  assert.deepEqual(requests, [[id, { revision: 5, layer: 'app', name: 'ui' }]]);
  for (const text of [
    '知識案の依頼全文（確認用）\n原文\ufffd\n',
    '送信先　example/rules　knowledge/ui　knowledge/ui.md',
    '適用先　base、team',
    '根拠　事実　src/a.ts:3「引用」',
    '未確認　影響範囲',
    'Git に送る差分\n+決定\n',
    '-preview preview-digest を追加',
  ]) {
    assert.ok(output.includes(text), `${text}\n${output}`);
  }
});

test('a shared decision warns about its readers, and a saved one links to the proposal', async () => {
  const args = ['knowledge', id, '-rev', '5', '-layer', 'app', '-name', 'ui', '-ref', 'answer-1'];
  const decision = { ...preview, project: 'app', origin_commit: 'c'.repeat(40) };
  const shown = await run({ proposeKnowledge: () => Promise.resolve(decision) }, [
    ...args,
    '-when',
    '表示するとき',
    '-rule',
    '負の値は 0 にする',
  ]);
  assert.ok(shown.output.includes('Git を閲覧できる人は全員、提案内容を読めます'));
  assert.ok(shown.output.includes('適用するプロジェクト　app'));
  assert.ok(shown.output.includes('決定の原文（確認用。Git に自動転記しません）\n原文'));

  const requests: unknown[] = [];
  const url = 'https://github.com/example/rules/pull/1';
  const saved = await run(
    {
      proposeKnowledge: (_source, request) => {
        requests.push(request.preview);
        return Promise.resolve({ ...decision, url });
      },
    },
    [...args, '-preview', 'preview-digest'],
  );
  assert.deepEqual(requests, ['preview-digest']);
  assert.equal(saved.output, `提案先\u3000${url}\n`);
});

test('context-edit passes the standard input unchanged and always answers with JSON', async () => {
  const requests: unknown[] = [];
  const editContext = (request: unknown) => {
    requests.push(wire(request));
    return Promise.resolve(change);
  };
  const text = '# 規約\r\n\u001b\n\n';
  const { output, reads } = await run({ editContext }, [...edit, '-issue', '3'], { input: text });
  assert.equal(reads, 1);
  assert.deepEqual(requests, [
    { profile: 'base', issue: 3, layer: 'app', commit: 'b'.repeat(40), file: 'rules.md', text },
  ]);
  assert.deepEqual(JSON.parse(output), change);
});

test('context-edit refuses an oversized text and does not wait for one that it cannot use', async () => {
  const editContext = () => Promise.resolve(change);
  await run({ editContext }, edit, { input: 'あ'.repeat(16 * 1024) });
  await assert.rejects(run({}, edit, { input: `${'あ'.repeat(16 * 1024)}a` }), (error: unknown) =>
    isApplicationError(error, 'invalid'),
  );
  const [cmd = '', ...incomplete] = edit.slice(0, -2);
  await assert.rejects(
    runExtra(cmd, incomplete, {
      service: only({}),
      creator,
      json: false,
      signal: new AbortController().signal,
      write: () => assert.fail('wrote something'),
      read: () => assert.fail('read the standard input'),
    }),
    (error: unknown) => isApplicationError(error, 'invalid'),
  );
});
