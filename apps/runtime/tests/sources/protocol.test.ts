import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';

import { replies } from '../../src/sources/protocol.js';
import type { Collection, LookupMode } from '../../src/sources/query.js';
import { lookupTool } from '../../src/sources/tool.js';

const files: Collection = new Map([['x.go', 'start 開始']]);

async function exchange(input: string, mode: LookupMode, chunkSize = 64 * 1024): Promise<string[]> {
  const bytes = Buffer.from(input);
  const chunks: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += chunkSize) chunks.push(bytes.subarray(at, at + chunkSize));
  const lines: string[] = [];
  for await (const line of replies(Readable.from(chunks), lookupTool(files, mode))) lines.push(line);
  return lines;
}

const call = (id: number, query: string): string =>
  `{"id":${id},"method":"tools/call","params":{"name":"lookup","arguments":${query}}}`;

test('each mode offers and accepts only its own operations', async () => {
  const input = [
    '{"id":1,"method":"tools/list"}',
    call(2, '{"operation":"read","path":"x.go"}'),
    call(3, '{"operation":"related","pattern":"start"}'),
  ].join('\n');
  for (const mode of ['sources', 'discovery', 'candidates'] as const) {
    const [list = '', read = '', related = '', ...rest] = await exchange(input, mode);
    assert.deepEqual(rest, []);
    assert.equal(list.includes('"related"'), mode !== 'sources', mode);
    assert.equal(list.includes('"limit"'), mode !== 'sources', mode);
    assert.equal(list.includes('"read"'), mode !== 'candidates', mode);
    assert.equal(read.includes('x.go:1: start 開始'), mode !== 'candidates', mode);
    assert.equal(related.includes('x.go:1: start 開始'), mode !== 'sources', mode);
    assert.equal(related.includes('Stage-start'), mode === 'candidates', mode);
  }
});

test('an ambiguous or unknown field is rejected instead of ignored', async () => {
  const bad = [
    '{"operation":"read","path":"x.go","path":"y.go"}',
    '{"operation":"read","PATH":"x.go"}',
    '{"operation":"read","path":1}',
    '{"operation":"read","path":"x.go","offset":0.5}',
    '{"path":"x.go"}',
    '[]',
    'null',
  ];
  const lines = await exchange(bad.map((query, id) => call(id, query)).join('\n'), 'sources');
  assert.equal(lines.length, bad.length);
  for (const line of lines) assert.match(line, /"code":-32602/);

  const [other = '', absent = ''] = await exchange(
    '{"id":1,"method":"tools/call","params":{"name":"run","arguments":{}}}\n' +
      call(2, '{"operation":"read","path":"x.go","pattern":null,"offset":null}'),
    'sources',
  );
  assert.match(other, /"code":-32602/);
  assert.match(absent, /x\.go:1: start/);
});

test('an oversized or malformed line does not affect the following requests', async () => {
  const input = `${'x'.repeat(96 * 1024)}\nnot json\n[]\n{"method":"notifications/initialized"}\n{"id":"a","method":"ping"}\n{"id":2,"method":"unknown"}`;
  // Small chunks also split the characters and lines at arbitrary positions.
  for (const chunkSize of [1000, 1024 * 1024]) {
    const lines = await exchange(input, 'sources', chunkSize);
    assert.deepEqual(
      lines.map((line): unknown => JSON.parse(line)),
      [
        { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'request too large' } },
        { jsonrpc: '2.0', id: 'a', result: {} },
        { jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'method not found' } },
      ],
    );
  }
  const [split = ''] = await exchange(call(1, '{"operation":"search","pattern":"開始"}'), 'sources', 1);
  assert.match(split, /x\.go:1: start 開始/);
});

test('a request is answered while the input stays open', { timeout: 10_000 }, async () => {
  const input = new PassThrough();
  const output = replies(input, lookupTool(files, 'sources'));
  input.write('{"id":1,"method":"ping"}\n');
  assert.equal((await output.next()).value, '{"jsonrpc":"2.0","id":1,"result":{}}\n');
  input.end();
  assert.equal((await output.next()).done, true);
});
