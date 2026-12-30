import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { stopOnSignals } from '../../src/startup/signals.js';

test('a signal that arrives twice at once stops in order, a later one ends the process', () => {
  const source = new EventEmitter();
  let time = 10_000;
  let forced = 0;
  const force = (): void => void (forced += 1);
  const signal = stopOnSignals(source, force, () => time);
  assert.equal(signal.aborted, false);

  source.emit('SIGINT');
  assert.equal(signal.aborted, true);
  time += 20;
  source.emit('SIGINT');
  source.emit('SIGTERM');
  assert.equal(forced, 0);

  time += 1_000;
  source.emit('SIGINT');
  assert.equal(forced, 1);
});
