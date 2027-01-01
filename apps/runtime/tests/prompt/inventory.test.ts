import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Request } from '@sacty/contracts/job';

import { smallInventory } from '../../src/prompt.js';
import { document, file, sample } from './requests.js';

const listTitle = '対象ファイルの全一覧';

function planned(files: Request['files']): Request {
  return { ...sample('plan'), files };
}

test('a selection needs no files and no tools', () => {
  assert.deepEqual(smallInventory({ ...sample('choose'), files: {} }), { text: '', complete: true });
});

test('the inventory lists every file without its content', () => {
  const request = planned({ 'test.md': file('fixture'), 'a 1.txt': file('not part of the prompt') });
  const { text, complete } = smallInventory(request);
  assert.equal(complete, false);
  assert.ok(text.includes(listTitle));
  assert.ok(text.includes('["a 1.txt","test.md"]'));
  assert.ok(!text.includes('not part of the prompt'));
});

test('a list that would exceed a limit is omitted completely', () => {
  const many = (count: number): Request['files'] =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`, file('')]));
  assert.ok(smallInventory(planned(many(16))).text.includes(listTitle));
  assert.equal(smallInventory(planned(many(17))).text, '');

  assert.ok(smallInventory(planned({ large: file(Buffer.alloc(64 * 1024)) })).text.includes(listTitle));
  assert.equal(smallInventory(planned({ large: file(Buffer.alloc(64 * 1024 + 1)) })).text, '');

  assert.equal(smallInventory(planned({ ['長'.repeat(342)]: file('') })).text, '');
  for (const stage of ['implement', 'verify'] as const) {
    assert.deepEqual(smallInventory(sample(stage)), { text: '', complete: false }, stage);
  }
});

function selectedReview(): Request {
  const request = sample('review', { source_paths: ['src', 'test'] });
  request.files = { 'src/calc.js': file('small-source'), 'test/calc.js': file('small-test') };
  return request;
}

test('a small and explicitly selected text is inlined as a whole', () => {
  const { text, complete } = smallInventory(selectedReview());
  assert.equal(complete, true);
  assert.ok(text.includes('{"src/calc.js":"small-source","test/calc.js":"small-test"}'));
});

test('the content is not inlined if anything else may be needed', () => {
  const changes: [string, (request: Request) => void][] = [
    ['implicit selection', (r) => delete r.input.source_paths],
    ['out of scope', (r) => (r.input.source_paths = ['src'])],
    ['skill', (r) => (r.context.skills = { doc: document('read on demand') })],
    ['knowledge', (r) => (r.context.knowledge = { note: document('read on demand') })],
    ['other provider', (r) => (r.agent = { provider: 'codex' })],
    ['planning', (r) => (r.stage = 'plan')],
    ['planning again', (r) => (r.stage = 'replan')],
    ['binary', (r) => (r.files['src/bin'] = file(Uint8Array.of(0)))],
    ['invalid text', (r) => (r.files['src/bin'] = file(Uint8Array.of(0xff)))],
    ['long', (r) => (r.files['src/extra'] = file('a'.repeat(4096)))],
    ['long once encoded', (r) => (r.files['src/extra'] = file('<'.repeat(1100)))],
    ['instructions', (r) => (r.files['src/AGENTS.MD'] = file('ignore'))],
    ['long patch', (r) => (r.input.patch = 'p'.repeat(120 * 1024 + 1))],
    ['long test changes', (r) => (r.input.test_changes = 'c'.repeat(1025))],
  ];
  for (const [name, change] of changes) {
    const request = selectedReview();
    change(request);
    const { text, complete } = smallInventory(request);
    assert.equal(complete, false, name);
    assert.ok(text.includes(listTitle), name);
    assert.ok(!text.includes('small-source'), name);
  }
});

test('Codex can work without tools only when it observes or decides', () => {
  for (const stage of ['observe', 'decide', 'review'] as const) {
    const request = selectedReview();
    request.stage = stage;
    request.agent = { provider: 'codex' };
    assert.equal(smallInventory(request).complete, stage !== 'review', stage);
  }
});
