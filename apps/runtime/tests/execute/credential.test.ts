import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Credential, Result } from '@sacty/contracts/job';
import type { Delta } from '@sacty/contracts/worktree';

import { containsCredential } from '../../src/execute/credential.js';
import { file } from '../prompt/requests.js';

const token = 'synthetic-access-token';
const login: Credential = {
  mode: 'subscription',
  value: JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: token, account: null, id_token: '' } }),
};
const key: Credential = { mode: 'api-key', value: 'synthetic"key' };

function result(summary: string, changes: Delta = {}): Result {
  return { summary, changes, usage: { input_tokens: 0, output_tokens: 0 } };
}

const encode = (text: string): string => Buffer.from(text).toString('base64');

test('finds a credential in any text, file name or file content', () => {
  const found: [Credential, Result][] = [
    [key, result(`before ${key.value} after`)],
    [key, result(encode(key.value))],
    [key, result('', { a: null, b: file(`text ${key.value}\n`) })],
    [key, result('', { b: file(`text ${encode(key.value)}`) })],
    [login, result(token)],
    [login, result('', { [`docs/${token}`]: null })],
    [login, result('', { b: file(Buffer.concat([Buffer.from([0xff, 0]), Buffer.from(token)])) })],
  ];
  for (const [credential, leaking] of found) {
    assert.equal(containsCredential(leaking, credential), true, JSON.stringify(leaking));
  }
});

test('an ordinary result does not match', () => {
  const ordinary = result('done', { a: null, b: file('access_token') });
  for (const credential of [undefined, key, login])
    assert.equal(containsCredential(ordinary, credential), false);
});
