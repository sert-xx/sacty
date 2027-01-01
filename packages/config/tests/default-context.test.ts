import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parse } from 'yaml';

import { defaultContext } from '../src/default-context.js';

const skillFile = 'skills/writing/SKILL.md';

test('the default layer only holds the rules and one skill', () => {
  // A manifest could lock the skill, and any other entry would add a setting.
  assert.deepEqual(Object.keys(defaultContext).sort(), ['rules.md', skillFile]);
  assert.ok(Object.isFrozen(defaultContext));
  for (const [name, text] of Object.entries(defaultContext)) {
    assert.match(text, /\S\n$/, name);
    assert.doesNotMatch(text, /[\r\uFEFF]/, name);
  }
});

test('the skill can be listed by its name and description', () => {
  const [, header = ''] = /^---\n([\s\S]*?)\n---\n/.exec(defaultContext[skillFile]) ?? [];
  const front: unknown = parse(header);
  assert.ok(typeof front === 'object' && front !== null);
  assert.ok('name' in front && 'description' in front);
  assert.deepEqual(Object.keys(front), ['name', 'description']);
  assert.equal(front.name, 'writing');
  assert.ok(typeof front.description === 'string');
  assert.match(front.description, /^\S.*使う。$/);
});

test('a project can replace or remove the skill without a broken reference', () => {
  assert.doesNotMatch(defaultContext['rules.md'], /writing|スキル/);
  for (const [name, text] of Object.entries(defaultContext)) {
    assert.doesNotMatch(text, /\]\(|\.\.\/|references\/|scripts\//, name);
  }
});

test('the skill yields to the request and to the rules of the repository', () => {
  const text = defaultContext[skillFile];
  const order = ['1. 依頼した人の指示と、指定された出力の形式', '2. 対象のリポジトリの', '3. このスキル'];
  const positions = order.map((item) => text.indexOf(item));
  assert.ok(positions.every((position) => position >= 0));
  assert.deepEqual(
    positions,
    positions.toSorted((a, b) => a - b),
  );
});

test('the defaults do not assume a product, a tool or a place', () => {
  const specific =
    /sacty|kouba|claude|codex|github|docker|kubernetes|\b(?:git|gh|npm|node|python|jq|mcp)\b|エージェント|~\/|\/tmp|https?:/i;
  for (const [name, text] of Object.entries(defaultContext)) assert.doesNotMatch(text, specific, name);
});
