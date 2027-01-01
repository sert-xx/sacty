import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Bundle, Material } from '../src/config.js';
import { digest, sha256 } from '../src/digest.js';
import type { Entry, Manifest } from '../src/job.js';
import type { ContextRecord } from '../src/task.js';

const plain: Material = {
  rules: [{ source: 'team/rules.md', text: '根拠を示す' }],
  skills: { audit: { source: 'team/skills/audit', text: '手順', locked: false } },
};

const packed: Material = {
  ...plain,
  skills: { audit: { source: 'team/skills/audit', text: '', locked: true, packed: true } },
  pack: 'a'.repeat(64),
};

const identify = (respond: Material): string => digest({ respond } satisfies Bundle);

// A task keeps this digest for as long as it exists. The text is spelled out,
// because encoding it again here would hide a change from the test.
test('guidance without a pack keeps its digest', () => {
  const text =
    '{"respond":{"rules":[{"source":"team/rules.md","text":"根拠を示す"}],' +
    '"skills":{"audit":{"locked":false,"source":"team/skills/audit","text":"手順"}}}}';
  assert.equal(identify(plain), sha256(text));
  assert.equal(
    identify({ ...plain, pack: undefined, denials: undefined, unavailable: undefined }),
    sha256(text),
  );
});

test('the digest of the guidance changes with everything that an approval relies on', () => {
  const source = 'team/agents';
  const variants: Material[] = [
    plain,
    packed,
    { ...packed, pack: 'b'.repeat(64) },
    { ...packed, denials: [{ provider: 'claude', source, rule: 'Read(./private/**)' }] },
    { ...packed, denials: [{ provider: 'codex', source, command: ['git', 'push'] }] },
    { ...packed, denials: [{ provider: 'codex', source, command: ['git push'] }] },
    { ...packed, denials: [{ provider: 'codex', source, unenforceable: '読み取れない禁止があります' }] },
    { ...packed, unavailable: [{ kind: 'mcp', source: 'team/mcp.yaml' }] },
    { ...packed, unavailable: [{ kind: 'mcp', source: 'team/mcp.yaml', name: 'stock' }] },
  ];
  assert.equal(new Set(variants.map(identify)).size, variants.length);
});

// The controller computes the digest from the record, and the runtime reports
// what has arrived. Both have to lead to the pack that the material names.
test('a record and a manifest identify the same pack', () => {
  const entry = (text: string): Entry => ({ digest: sha256(text), lines: 1, bytes: text.length });
  const guide = entry('guide');
  const table = entry('table');
  const record: ContextRecord = {
    format: 'sacty-v1',
    reader: 1,
    items: [{ kind: 'skill', name: 'audit', source: 'team/skills/audit', use: 'adopted', locked: true }],
    files: { 'skills/audit/SKILL.md': guide, 'skills/audit/table.csv': table },
    warnings: [],
  };
  const manifest = (pack: Manifest['pack']): Manifest => ({ commit: 'c'.repeat(40), entries: {}, pack });
  const pack = digest(record.files);

  const arrived = manifest({ 'skills/audit/table.csv': table, 'skills/audit/SKILL.md': guide });
  assert.equal(digest(arrived.pack), pack);

  const others: Manifest['pack'][] = [
    { 'skills/audit/SKILL.md': guide },
    { 'skills/audit/SKILL.md': guide, 'skills/audit/table.csv': entry('other') },
    { 'skills/audit/SKILL.md': guide, 'skills/audit/data.csv': table },
  ];
  for (const other of others) assert.notEqual(digest(manifest(other).pack), pack);

  // The digest of the manifest names the environment in every later request.
  assert.notEqual(digest(arrived), digest(manifest(undefined)));
});
