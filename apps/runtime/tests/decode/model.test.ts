import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codexModels } from '../../src/decode/model.js';

const requested = 'gpt-6.1-terra';
const other = 'gpt-6-luna';

const item = (type: string, fields: object = {}): object => {
  return { type: 'item.completed', item: { type, ...fields } };
};
const rerouted = (from: string, to: string): object =>
  item('error', { message: `model rerouted: ${from} -> ${to} (HighRiskCyberActivity)` });

const notice = rerouted(requested, other);
const started = [{ type: 'thread.started' }, { type: 'turn.started' }];
const reply = item('agent_message', { text: '確認しました。' });
const command = item('command_execution', { command: 'npm test' });
const completed = { type: 'turn.completed' };

function print(events: readonly unknown[]): string {
  return events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event))).join('\n');
}

test('one reply after the notice was written by the new model alone', () => {
  const cases = [
    [notice, completed],
    [...started, notice, item('reasoning'), reply, completed],
    [...started, notice, item('reasoning'), item('reasoning'), reply, item('reasoning'), completed],
    [...started, notice, { type: 'turn.failed' }],
  ];
  for (const events of cases) {
    assert.deepEqual(codexModels(print(events), requested), [other], print(events));
    // Without a configured model, the notice still names the one that was used.
    assert.deepEqual(codexModels(print(events), undefined), [other], print(events));
  }
});

test('a sum that can belong to both models names both', () => {
  const warning = item('error', { message: 'Something happened.' });
  const cases: Record<string, unknown[]> = {
    'a warning before the notice': [warning, notice, reply, completed],
    'a warning after the notice': [notice, warning, reply, completed],
    'a change after a reply': [reply, notice, completed],
    'a change after nothing but reasoning': [item('reasoning'), notice, reply, completed],
    'reasoning on both sides': [item('reasoning'), notice, item('reasoning'), reply, completed],
    'reasoning before a failure': [item('reasoning'), notice, { type: 'turn.failed' }],
    'a change after a command': [command, notice, reply, completed],
    'a request after a command': [notice, command, reply, completed],
    'a tool that nobody knows': [notice, item('something_new'), completed],
    'a second reply': [notice, reply, reply, completed],
    'a connection that recovered': [notice, { type: 'error', message: 'Reconnecting...' }, reply, completed],
    'a second notice': [notice, notice, reply, completed],
    'a second turn': [notice, reply, completed, reply, completed],
    'a line that cannot be read': [notice, 'warning', reply, completed],
    'no end': [notice, reply],
  };
  for (const [name, events] of Object.entries(cases)) {
    assert.deepEqual(codexModels(print([...started, ...events]), requested), [requested, other], name);
  }
  const back = [notice, rerouted(other, requested), reply, completed];
  assert.deepEqual(codexModels(print(back), requested), [requested, other]);
});

test('without a notice about another model, none is named', () => {
  const text = 'model rerouted: gpt-6.1-terra -> gpt-6-luna (HighRiskCyberActivity)';
  const cases: Record<string, unknown[]> = {
    'no notice': [reply, completed],
    'no output': [],
    'quoted by the model': [item('agent_message', { text, message: text }), completed],
    'quoted by a command': [item('command_execution', { message: text }), completed],
    'another notice': [item('error', { message: 'Model metadata for `gpt-6.1-terra` not found.' }), completed],
    'the requested model': [rerouted(other, requested), reply, completed],
  };
  for (const [name, events] of Object.entries(cases)) {
    assert.deepEqual(codexModels(print(events), requested), [], name);
  }
});
