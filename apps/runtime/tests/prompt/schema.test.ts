import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { InstructionMode, Request } from '@sacty/contracts/job';
import { counterexample, Stage } from '@sacty/contracts/policy';

import { requestSchema } from '../../src/prompt.js';
import { decision, sample } from './requests.js';

interface Schema {
  type?: string;
  enum?: string[];
  items?: Schema;
  required?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  anyOf?: Schema[];
}

function schemaOf(request: Request): Schema {
  return JSON.parse(requestSchema(request)) as Schema;
}

function fieldsOf(request: Request): string[] {
  return Object.keys(schemaOf(request).properties ?? {}).sort();
}

/** Both providers reject an object with optional or unknown fields. */
function assertClosed(schema: Schema): void {
  if (schema.type === 'object') {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties ?? {}));
  }
  const children = [...Object.values(schema.properties ?? {}), ...(schema.anyOf ?? [])];
  if (schema.items) children.push(schema.items);
  children.forEach(assertClosed);
}

const common = ['assumptions', 'evidence', 'reason', 'unknowns'];

test('only an open request can choose the deliverable', () => {
  const deliverables: [InstructionMode, string[]][] = [
    ['ask', ['answer', 'epic', 'inspect', 'page', 'proposal', 'use_inspection']],
    ['research', ['answer']],
    ['epic', ['epic']],
    ['research-epic', ['answer', 'epic']],
    ['page', ['page']],
    ['plan', ['proposal']],
  ];
  for (const [mode, fields] of deliverables) {
    const request = sample('respond', { mode });
    assert.deepEqual(fieldsOf(request), [...common, ...fields].sort(), mode);
    assert.equal(requestSchema(request).includes('"anyOf"'), mode === 'ask', mode);
  }
});

test('every reply has a closed schema for its stage', () => {
  const fields: Partial<Record<Stage, string[]>> = {
    choose: ['name', 'reason'],
    plan: ['approach', 'criteria', 'excludes', 'goal', 'parallel', 'question'],
    replan: ['groups', 'reason'],
    implement: ['dependency', 'question', 'summary'],
    review: ['findings', 'summary', 'verdict'],
    observe: ['signals', 'summary'],
    decide: ['action', 'corrections', 'responses', 'verdict'],
  };
  for (const stage of Object.values(Stage)) {
    if (stage === 'verify') continue;
    const request = sample(stage);
    assertClosed(schemaOf(request));
    if (stage !== 'respond') assert.deepEqual(fieldsOf(request), fields[stage], stage);
  }
  assert.throws(() => requestSchema(sample('verify')));
});

test('a counterexample proposes an operation and never a signal', () => {
  assert.deepEqual(fieldsOf(sample('observe', { lens: counterexample })), ['probe_input', 'summary']);
});

test('a decision receives extra answers only when they apply', () => {
  const uses = (request: Request): string[] | undefined =>
    schemaOf(request).properties?.responses?.items?.properties?.use?.enum;
  assert.deepEqual(uses(decision()), ['fix', 'dismiss', 'ask']);
  assert.deepEqual(uses(decision({}, ['earlier'])), ['fix', 'keep', 'dismiss', 'ask']);
  assert.ok(!fieldsOf(decision({ repair_bases: [] })).includes('repair_from'));

  const compared = decision({ repair_bases: ['current', 'original'] }, ['earlier']);
  const schema = schemaOf(compared);
  assertClosed(schema);
  assert.deepEqual(schema.properties?.repair_from?.enum, ['current', 'original']);
  for (const name of ['reconsider', 'watch']) assert.ok(fieldsOf(compared).includes(name), name);
  assert.deepEqual(uses(compared), ['fix', 'keep', 'dismiss', 'ask']);
});
