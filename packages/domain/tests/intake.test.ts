import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TaskMode } from '@sacty/contracts/task';

import { chooseLenses, chooseMode, startRequest } from '../src/intake.js';
import type { RequestFacts } from '../src/intake.js';
import { questionMode } from '../src/policy.js';

const criteria = ['空なら 0 件を返す'];
const facts = (changes: Partial<RequestFacts> = {}): RequestFacts => ({
  mode: 'auto',
  criteria: [],
  orchestrated: false,
  notes: false,
  scoped: false,
  environment: false,
  described: false,
  referenced: false,
  ...changes,
});

test('an unstated mode never starts a change with an orchestrator', () => {
  assert.equal(chooseMode(undefined, false), 'auto');
  assert.equal(chooseMode(undefined, true), 'ask');
  assert.equal(chooseMode('auto', true), 'auto');
  assert.equal(chooseMode('ask', false), 'ask');
});

test('an orchestrator receives every perspective', () => {
  assert.deepEqual(chooseLenses(undefined, false), ['acceptance']);
  assert.deepEqual(chooseLenses(['acceptance', 'scope'], false), ['acceptance', 'scope']);
  assert.deepEqual(chooseLenses(['acceptance'], true), ['acceptance', 'scope', 'maintenance']);
});

test('stated criteria decide whether a proposal comes first', () => {
  assert.deepEqual(startRequest(facts()), { stage: 'plan', mode: 'auto' });
  assert.deepEqual(startRequest(facts({ criteria })), { stage: 'implement', mode: 'auto' });
  assert.deepEqual(startRequest(facts({ mode: 'plan', criteria })), { stage: 'plan', mode: 'plan' });
  assert.throws(() => startRequest(facts({ mode: 'quick' })), /受け入れ条件が必要/);
});

test('a refusal explains what to change', () => {
  assert.throws(() => startRequest(facts({ mode: 'ask' })), /統括が必要です。設定から/);
  assert.throws(() => startRequest(facts({ referenced: true })), /統括が必要です。設定から/);
  assert.throws(() => startRequest(facts({ mode: 'prepare' })), /作業環境だけを選び/);
  assert.throws(() => startRequest(facts({ criteria, notes: true })), /開発を依頼できません/);
  const scoped = facts({ mode: 'ask', orchestrated: true, notes: true, scoped: true });
  assert.throws(() => startRequest(scoped), /変更範囲を指定できません/);
});

/** Undefined if the request has to be refused. */
function expected(request: RequestFacts): ReturnType<typeof startRequest> | undefined {
  const { mode, orchestrated, notes, scoped, environment, described, referenced } = request;
  const stated = request.criteria.length > 0;
  if (referenced && !orchestrated) return undefined;
  if (mode === 'prepare') {
    return environment && !described && !referenced && !stated ? { stage: 'verify', mode } : undefined;
  }
  if (questionMode(mode)) return orchestrated && !(notes && scoped) ? { stage: 'respond', mode } : undefined;
  if (notes || (mode === 'quick' && !stated)) return undefined;
  if (mode !== 'plan' && stated) return { stage: 'implement', mode };
  return referenced ? { stage: 'respond', mode: 'plan' } : { stage: 'plan', mode };
}

test('no combination reaches a stage that the request does not allow', () => {
  for (const mode of Object.values(TaskMode)) {
    for (let bits = 0; bits < 1 << 7; bits++) {
      const on = (bit: number): boolean => (bits & (1 << bit)) !== 0;
      const request = facts({
        mode,
        criteria: on(0) ? criteria : [],
        orchestrated: on(1),
        notes: on(2),
        scoped: on(3),
        environment: on(4),
        described: on(5),
        referenced: on(6),
      });
      const result = expected(request);
      if (result === undefined) assert.throws(() => startRequest(request), Error, JSON.stringify(request));
      else assert.deepEqual(startRequest(request), result, JSON.stringify(request));
    }
  }
});
