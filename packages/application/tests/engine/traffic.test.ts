import assert from 'node:assert/strict';
import test from 'node:test';

import type { Request } from '@sacty/contracts/job';
import type { Traffic } from '@sacty/contracts/task';

import { countRequest, payloadSize } from '../../src/engine/traffic.js';

const request: Request = {
  version: 1,
  id: 'a'.repeat(32),
  stage: 'respond',
  timeout_seconds: 60,
  files: { 'a.txt': { data: Buffer.from('在庫').toString('base64') } },
  context: { rules: [], skills: {} },
  agent: { provider: 'claude' },
  input: { title: '在庫', request: '', criteria: [] },
};

function counted(value: Request): Traffic {
  const traffic: Traffic = { loads: 2, files: 9, source_bytes: 9, sent_bytes: 10, received_bytes: 4 };
  countRequest(traffic, value);
  return traffic;
}

test('a request counts its files by their content and never its credential', () => {
  const sent = 10 + payloadSize(request);
  const expected = { loads: 3, files: 1, source_bytes: 6, sent_bytes: sent, received_bytes: 4 };
  assert.deepEqual(counted(request), expected);
  assert.deepEqual(counted({ ...request, credential: { mode: 'api-key', value: 'synthetic' } }), expected);
});

test('a request to a loaded environment does not count as another load', () => {
  const overlay: Request = { ...request, files: {}, workspace: { digest: 'b'.repeat(64) } };
  const { loads, files, source_bytes } = counted(overlay);
  assert.deepEqual([loads, files, source_bytes], [2, 9, 9]);
});
