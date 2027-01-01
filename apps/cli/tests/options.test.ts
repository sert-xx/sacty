import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isApplicationError } from '@sacty/application/errors';

import { HelpRequest } from '../src/extra/arguments.js';
import { CommandOptions } from '../src/options.js';

test('a repeated option keeps every value in order', () => {
  const options = new CommandOptions();
  const paths = options.list('path');
  const title = options.text('title');
  const now = options.flag('now');
  options.parse(['-path', 'src/a', '-now', '--path=-b', '-title', '-path', '-path', '-now']);
  assert.deepEqual(paths.value, ['src/a', '-b', '-now']);
  assert.equal(title.value, '-path');
  assert.equal(now.value, true);
});

test('the options in front of a command end at its name', () => {
  const options = new CommandOptions();
  const config = options.text('config');
  const json = options.flag('json');
  assert.deepEqual(options.parseLeading(['-json', '-config', 'create', 'create', '-config', 'b']), [
    'create',
    '-config',
    'b',
  ]);
  assert.equal(config.value, 'create');
  assert.equal(json.value, true);
  assert.deepEqual(new CommandOptions().parseLeading([]), []);
});

test('malformed options are refused', () => {
  for (const args of [['-path'], ['-other', 'a'], ['text'], ['-'], ['--'], ['-path', 'a', 'text']]) {
    const options = new CommandOptions();
    options.list('path');
    assert.throws(
      () => options.parse(args),
      (error: unknown) => isApplicationError(error, 'invalid'),
      args.join(' '),
    );
  }
  assert.throws(() => new CommandOptions().parseLeading(['--help', 'list']), HelpRequest);
});
