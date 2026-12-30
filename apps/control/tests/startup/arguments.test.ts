import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseArguments } from '../../src/startup/arguments.js';

const nothing = { config: undefined, state: undefined, driver: undefined, dsn: undefined };

test('without a selection, the console is for this machine only', () => {
  const expected = {
    paths: nothing,
    listen: '127.0.0.1:4780',
    origin: '',
    tokenRef: '',
    adminRef: '',
    help: false,
  };
  assert.deepEqual(parseArguments([], {}), expected);
  assert.deepEqual(parseArguments(['serve'], { SACTY_V2_LISTEN: '', SACTY_V2_ACCESS_REF: '' }), expected);
});

test('the arguments are those of the serve command, before and after its name', () => {
  const args =
    '-config a.yaml -state data -driver postgres -dsn-ref env:DSN -admin-ref env:ADMIN ' +
    'serve -listen 0.0.0.0:8080 -public-origin https://factory.test -token-ref env:ACCESS';
  const expected = {
    paths: { config: 'a.yaml', state: 'data', driver: 'postgres', dsn: 'env:DSN' },
    listen: '0.0.0.0:8080',
    origin: 'https://factory.test',
    tokenRef: 'env:ACCESS',
    adminRef: 'env:ADMIN',
    help: false,
  };
  assert.deepEqual(parseArguments(args.split(' '), {}), expected);
  assert.equal(parseArguments(['--listen=[::1]:0'], {}).listen, '[::1]:0');
  assert.equal(parseArguments(['-help'], {}).help, true);
});

test('an argument replaces the environment', () => {
  const env = {
    SACTY_V2_LISTEN: '127.0.0.1:8080',
    SACTY_V2_PUBLIC_ORIGIN: 'https://factory.test',
    SACTY_V2_ACCESS_REF: 'env:ACCESS',
    SACTY_V2_ADMIN_REF: 'env:ADMIN',
  };
  const { listen, origin, tokenRef, adminRef } = parseArguments(['-token-ref', 'env:OTHER'], env);
  assert.deepEqual(
    [listen, origin, tokenRef, adminRef],
    ['127.0.0.1:8080', 'https://factory.test', 'env:OTHER', 'env:ADMIN'],
  );
  // An empty argument must not turn a public setup into a local one.
  assert.equal(parseArguments(['-public-origin', ''], env).origin, 'https://factory.test');
});

test('unknown or incomplete arguments are refused without repeating them', () => {
  for (const args of ['work', 'serve serve', '-managed', '-token synthetic', '-listen']) {
    assert.throws(
      () => parseArguments(args.split(' '), {}),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /serve の引数が不正です/);
        return !error.message.includes('synthetic');
      },
      args,
    );
  }
});
