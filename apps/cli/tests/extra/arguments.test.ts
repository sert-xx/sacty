import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isApplicationError } from '@sacty/application/errors';

import { runExtra } from '../../src/extra.js';
import { Options } from '../../src/extra/arguments.js';
import { terminalText } from '../../src/extra/output.js';
import { creator, id, only, run } from './support.js';

const commands = [
  'recall',
  'feedback',
  'learn',
  'knowledge',
  'context-edit',
  'page-preview',
  'page-publish',
  'page-reconcile',
  'page-release',
  'sharing',
  'artifact',
  'decisions',
];

test('an option takes the next argument as it is, even with a leading hyphen', () => {
  const options = new Options();
  const note = options.text('note');
  const revision = options.integer('rev');
  const diff = options.flag('diff');
  options.parse(['-note', '- 一つ目\n- 二つ目', '--rev=7', '-diff']);
  assert.deepEqual([note.value, revision.value, diff.value], ['- 一つ目\n- 二つ目', 7, true]);
  options.parse(['-note=a=b', '-diff=false', '-rev', '8']);
  assert.deepEqual([note.value, revision.value, diff.value], ['a=b', 8, false]);
});

test('a default applies only to an omitted option', () => {
  for (const [args, expected] of [
    [[], 'ask'],
    [['-mode', 'page'], 'page'],
    [['-mode', ''], ''],
  ] as const) {
    const options = new Options();
    const mode = options.text('mode', 'ask');
    options.parse(args);
    assert.equal(mode.value, expected);
  }
});

test('malformed options are refused', () => {
  for (const args of [
    ['-rev'],
    ['-rev', '1.5'],
    ['-rev', ''],
    ['-rev', '99999999999999999999'],
    ['-diff=maybe'],
    ['-other', '1'],
    ['-constructor', '1'],
    ['text'],
    ['-'],
    ['--'],
  ]) {
    const options = new Options();
    options.integer('rev');
    options.flag('diff');
    assert.throws(
      () => options.parse(args),
      (error: unknown) => isApplicationError(error, 'invalid'),
      JSON.stringify(args),
    );
  }
});

test('incomplete commands never reach the service', async () => {
  for (const args of [
    ...commands.map((command) => [command]),
    ...commands.map((command) => [command, '../other', '-rev', '1']),
    ['recall', id, 'extra'],
    ['feedback', id, '-rev', '0', '-ref', 'check-1', '-mode', 'watch', '-reason', '再発'],
    ['feedback', id, '-rev', '1', '-ref', 'check-1', '-mode', 'delete', '-reason', '再発'],
    ['feedback', id, '-rev', '1', '-ref', 'check-1', '-mode', 'watch'],
    ['learn', id, '-ref', 'decision-1', '-rev', '0'],
    ['learn', id, '-rev', '1'],
    ['knowledge', id, '-name', 'ui', '-rev', '1'],
    ['knowledge', id, '-layer', 'app', '-name', 'ui'],
    ['context-edit', '-name', 'base', '-layer', 'app', '-file', 'rules.md'],
    ['page-preview', id],
    ['page-publish', id, '-rev', '1', '-target', 'docs'],
    ['page-publish', id, '-target', 'docs', '-preview', 'digest'],
    ['page-reconcile', id, '-page-id', '1'],
    ['page-release', id, '-edition', 'edition-1', '-stopped', '-absent'],
    ['page-release', id, '-rev', '1', '-stopped', '-absent'],
    ['page-release', id, '-rev', '1', '-edition', 'edition-1', '-stopped'],
    ['page-release', id, '-rev', '1', '-edition', 'edition-1', '-absent', '-stopped=false'],
    ['sharing', id, '-rev', '1', '-mode', 'stop'],
    ['sharing', `${id}@0`, '-rev', '1', '-mode', 'stop'],
    ['sharing', `${id}@01`, '-rev', '1', '-mode', 'stop'],
    ['sharing', `${id}@2`, '-rev', '1', '-mode', 'delete'],
    ['sharing', `${id}@2`, '-mode', 'stop'],
    ['artifact', `${id}@2@3`],
    ['artifact', `${id}@2`, 'extra'],
    ['decisions', id, 'extra'],
  ]) {
    await assert.rejects(
      run({}, args),
      (error: unknown) => isApplicationError(error, 'invalid'),
      args.join(' '),
    );
  }
});

test('every command explains its use without an operation', async () => {
  for (const command of commands) {
    const { output, reads } = await run({}, [command, '-help']);
    assert.ok(output.startsWith(`${command} `), command);
    assert.equal(reads, 0);
  }
  const { output } = await run({}, ['recall', id, '-h']);
  assert.ok(output.startsWith('recall ID'));
});

test('other commands are left to the caller', async () => {
  for (const command of ['show', 'help', '', 'constructor']) {
    const known = await runExtra(command, [], {
      service: only({}),
      creator,
      json: false,
      signal: new AbortController().signal,
      write: () => assert.fail('wrote something'),
      read: () => assert.fail('read the standard input'),
    });
    assert.equal(known, false, command);
  }
});

test('control characters stay visible instead of acting on the terminal', () => {
  assert.equal(terminalText('失敗\n\tログ\u001b[2J\u202e\u009b\r'), '失敗\n\tログ\ufffd[2J\ufffd\ufffd\ufffd');
});
