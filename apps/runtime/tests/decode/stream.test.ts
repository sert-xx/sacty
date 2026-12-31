import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readRun, type RunEnd, RunReader } from '../../src/decode/stream.js';

type Printed = object | string;

const start = { type: 'system', subtype: 'init' };
const notice = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } };
const shown = { type: 'assistant', is_api_error_message: true };
const reply = { type: 'assistant', message: { content: [{ type: 'text', text: '確認します。' }] } };
const material = { type: 'user', message: { content: [{ type: 'tool_result', content: '合成機密の本文' }] } };
const envelope = { type: 'result', subtype: 'success', result: '保存しました。' };

/** A string is printed as it is. */
function print(...lines: Printed[]): Buffer {
  const texts = lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line)));
  return Buffer.from(texts.map((text) => `${text}\n`).join(''));
}

/** Only a login prints its whole work. */
function read(output: Buffer): RunEnd {
  return readRun(output, 'subscription');
}

function kept(output: Buffer, maxLine = 1024, step = output.length): { text: string; truncated: boolean } {
  const reader = new RunReader(maxLine);
  for (let i = 0; i < output.length; i += step) reader.add(output.subarray(i, i + step));
  const before = reader.truncated;
  const text = reader.bytes().toString();
  // The answer does not depend on when it is asked for.
  assert.equal(reader.truncated, before);
  return { text, truncated: before };
}

test('only the end of a run stays, however its output arrives', () => {
  const output = print(start, reply, material, '', notice, shown, envelope);
  const expected = print(notice, envelope).toString();
  for (const step of [1, 7, 64, output.length]) {
    assert.deepEqual(kept(output, 1024, step), { text: expected, truncated: false }, String(step));
  }
  // The last line needs no end of its own, and what was kept reads the same again.
  for (const text of [output.subarray(0, -1), output, Buffer.from(expected)]) {
    assert.deepEqual(read(text), { envelope, notice });
  }
});

test('without a report, no format has an end', () => {
  for (const text of ['', '\n', 'done', '[]', '{"type":"result"', '{"type":"assistant"}']) {
    for (const mode of ['subscription', 'api-key', 'bedrock'] as const) {
      const end = readRun(Buffer.from(text), mode);
      assert.deepEqual(end, { envelope: undefined, notice: undefined }, `${mode}: ${text}`);
    }
  }
});

test('the format without the work is the report alone', () => {
  const text = JSON.stringify(envelope);
  for (const mode of ['api-key', 'bedrock', undefined] as const) {
    // The space around it and the line breaks within it mean nothing.
    for (const alone of [text, `\n${text}\n`, JSON.stringify(envelope, null, 2)]) {
      assert.deepEqual(readRun(Buffer.from(alone), mode), { envelope, notice: undefined }, alone);
    }
    for (const mixed of [
      print('warning', envelope),
      print(envelope, 'warning'),
      print(start, envelope),
      print(envelope, start),
      print(envelope, envelope),
      print(notice, shown, envelope),
    ]) {
      const end = readRun(mixed, mode);
      assert.deepEqual(end, { envelope: undefined, notice: undefined }, mixed.toString());
    }
  }
});

test('a notice only explains the failure that comes right after it', () => {
  const allowed = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } };
  assert.deepEqual(read(print(notice, allowed, shown, envelope)).notice, allowed);
  const between: Record<string, Printed> = {
    'an answer of the model': reply,
    'the output of a tool': material,
    'an event that nobody knows': { type: 'something_new' },
    'an event of the CLI': start,
    'plain text': 'warning',
    'a line that was cut off': '{"type":"rate_limit_event","rate_limit_info":{"sta',
  };
  for (const [name, line] of Object.entries(between)) {
    assert.deepEqual(read(print(notice, line, shown, envelope)), { envelope, notice: undefined }, name);
  }
  // Whatever follows the report shows that the run did not end with this failure.
  for (const line of [notice, envelope, start, 'warning']) {
    assert.deepEqual(read(print(notice, shown, envelope, line)), { envelope, notice: undefined });
  }
});

test('a report does not count if the work went on or the rest cannot be read', () => {
  const after: Record<string, Printed> = {
    'an answer of the model': reply,
    'the output of a tool': material,
    'another failure': shown,
    'a line that was cut off': '{"type":"assist',
  };
  for (const [name, line] of Object.entries(after)) {
    assert.deepEqual(read(print(envelope, line)), { envelope: undefined, notice: undefined }, name);
  }
  const later = { ...envelope, result: '後の報告' };
  assert.deepEqual(read(print(envelope, reply, later)).envelope, later);
});

test('a line that is too long is only a loss if the report is missing', () => {
  const long = { type: 'user', message: 'a'.repeat(200) };
  for (const step of [1, 50, 1000]) {
    assert.deepEqual(kept(print(notice, long, envelope), 100, step), {
      text: print(envelope).toString(),
      truncated: false,
    });
    for (const output of [print(notice, envelope, long), print(notice, envelope, long).subarray(0, -1)]) {
      assert.deepEqual(kept(output, 100, step), { text: '', truncated: true });
    }
  }
});

test('plain text is kept for the diagnosis, but only a little of it', () => {
  assert.equal(kept(print('Not logged in', reply)).text, 'Not logged in\n');
  const line = 'あ'.repeat(300);
  const { text } = kept(print(...Array<string>(1000).fill(line), envelope));
  assert.ok(Buffer.byteLength(text) < 40 * 1024);
  // No character is cut, and the report is still there.
  assert.deepEqual([...new Set(text.split('\n'))], [line, JSON.stringify(envelope), '']);
});
