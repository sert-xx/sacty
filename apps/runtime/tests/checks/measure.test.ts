import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';

import type { Request, SampleStatus } from '@sacty/contracts/job';
import { sampleKey, validateResult } from '@sacty/domain/job';

import { measure } from '../../src/checks/measure.js';
import { markEnvironment, prepareArea, shell, verification } from './support.js';

function measurement(command: string[], extra: Partial<Request> = {}): Request {
  const base = verification([command], { probe_input: '{"id":"sample"}', ...extra });
  return { ...base, input: { ...base.input, mode: 'measure' } };
}

test('runs twice from a fresh state with nothing but the input', async (t) => {
  markEnvironment(t);
  const command = shell(`
    test -z "$SACTY_TEST_MARKER" && test ! -f generated && test ! -f "$HOME/seen" && test "$#" = 0 || exit 7
    touch generated "$HOME/seen"
    cat`);
  const input = '{"case":"$(touch source.txt)","n":1}';
  const request = measurement(command, { probe_input: input });
  const { root, dir, home } = await prepareArea(t, request.files);
  const result = await measure(request, dir, home);
  assert.deepEqual(result.sample, { key: sampleKey(request.id, command, input), status: 'ok', value: input });
  validateResult(result, 'verify');
  assert.deepEqual((await readdir(root)).sort(), ['home', 'source']);
});

test('an unreliable answer is a status without a value', async (t) => {
  const cases: [string[], SampleStatus][] = [
    [shell(`printf '{"a":1,"a":1}'`), 'invalid'],
    [shell('echo true'), 'invalid'],
    [shell(`printf '{"a":"\\377"}'`), 'invalid'],
    [shell(`printf '{"data":"%05000d"}' 1`), 'invalid'],
    [shell(`printf '{"pid":%s}' "$$"`), 'unstable'],
    [shell('echo confidential >&2; exit 12'), 'unavailable'],
    [['/missing/sacty-command'], 'unavailable'],
    [shell('sleep 30'), 'timeout'],
  ];
  for (const [command, status] of cases) {
    const request = measurement(command, { timeout_seconds: 2 });
    const { dir, home } = await prepareArea(t, request.files);
    const result = await measure(request, dir, home);
    const key = sampleKey(request.id, command, '{"id":"sample"}');
    assert.deepEqual(result.sample, { key, status }, command.join(' '));
    validateResult(result, 'verify');
  }
});

test('an interrupted measurement is not an answer', async (t) => {
  const request = measurement(shell('cat'));
  const { dir, home } = await prepareArea(t, request.files);
  const result = await measure(request, dir, home, AbortSignal.abort());
  assert.equal(result.sample?.status, 'unavailable');
});

test('a command that alters the source gives no sample', async (t) => {
  const request = measurement(shell(`echo other > source.txt; echo '{}'`));
  const { dir, home } = await prepareArea(t, request.files);
  for (let i = 0; i < 2; i++) {
    const result = await measure(request, dir, home);
    assert.equal(result.problem?.code, 'workspace_changed');
    assert.equal(result.sample, undefined);
  }
});
