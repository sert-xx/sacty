import assert from 'node:assert/strict';
import { test } from 'node:test';

import { validateAgent, validateCredential, validSubscription } from '../../src/job.js';

const tokens = { access_token: 'synthetic' };
const login = JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens });
const compatible = { mode: 'openai-compatible', value: 'synthetic', base_url: 'https://models.example/v1' };
const bedrock = { mode: 'bedrock', value: 'synthetic', region: 'ap-northeast-1' };

test('runtime is an empty connection marker for Codex only', () => {
  const marker = { mode: 'runtime', value: '' };
  validateCredential(marker, 'codex');
  assert.throws(() => validateCredential(marker, 'claude'));
  for (const extra of [{ value: 'sent' }, { region: 'ap-northeast-1' }, { base_url: '' }, { secret: 'ref' }]) {
    assert.throws(() => validateCredential({ ...marker, ...extra }, 'codex'));
  }
});

test('an agent has only the options of its provider', () => {
  for (const good of [
    { provider: 'claude', max_turns: 100 },
    { provider: 'codex', model: 'vendor/model:1', reasoning_effort: 'xhigh' },
  ]) {
    validateAgent(good);
  }
  for (const bad of [
    null,
    { provider: 'other' },
    { provider: '' },
    { provider: 'codex', max_turns: 1 },
    { provider: 'claude', max_turns: 101 },
    { provider: 'claude', max_turns: -1 },
    { provider: 'claude', model: '--dangerous' },
    { provider: 'claude', reasoning_effort: 'extreme' },
    { provider: 'claude', command: ['sh'] },
  ]) {
    assert.throws(() => validateAgent(bad), Error, JSON.stringify(bad));
  }
});

test('a credential matches its provider and connection', () => {
  validateCredential({ mode: 'api-key', value: 'synthetic' }, 'claude');
  validateCredential({ mode: 'subscription', value: 'synthetic' }, 'claude');
  validateCredential({ mode: 'subscription', value: login }, 'codex');
  validateCredential(bedrock, 'claude');
  validateCredential({ ...bedrock, endpoint: 'mantle', mantle_path: '/openai/v1' }, 'codex');
  validateCredential(compatible, 'codex');
  const rejected: [unknown, string][] = [
    [{ mode: 'api-key', value: '' }, 'claude'],
    [{ mode: 'api-key', value: 'a\nb' }, 'claude'],
    [{ mode: 'api-key', value: 'a\0b' }, 'claude'],
    [{ mode: 'api-key', value: 'a'.repeat(256 * 1024 + 1) }, 'claude'],
    [{ mode: 'api-key', value: 'synthetic' }, 'other'],
    [{ mode: 'password', value: 'synthetic' }, 'claude'],
    [{ mode: 'api-key', value: 'synthetic', secret: 'reference' }, 'claude'],
    [{ mode: 'api-key', value: 'synthetic', region: 'ap-northeast-1' }, 'claude'],
    [{ mode: 'api-key', value: 'synthetic', base_url: 'https://models.example' }, 'codex'],
    [{ mode: 'subscription', value: 'synthetic' }, 'codex'],
    [{ ...bedrock, region: 'tokyo' }, 'claude'],
    [{ ...bedrock, endpoint: 'runtime' }, 'claude'],
    [{ ...bedrock, endpoint: 'other' }, 'codex'],
    [{ ...bedrock, mantle_path: '/v1' }, 'codex'],
    [{ ...bedrock, endpoint: 'mantle', mantle_path: '/v2' }, 'codex'],
    [compatible, 'claude'],
  ];
  for (const [value, provider] of rejected) {
    assert.throws(() => validateCredential(value, provider), Error);
  }
});

test('the connection uses HTTPS unless it stays on this host', () => {
  for (const base_url of ['http://localhost:8080/v1', 'http://127.0.0.1:1', 'http://[::1]:8080/v1']) {
    validateCredential({ ...compatible, base_url }, 'codex');
  }
  for (const base_url of [
    '',
    'models.example/v1',
    'http://models.example/v1',
    'http://127.0.0.1.example/v1',
    'https://user@models.example/v1',
    'https://user:pass@models.example/v1',
    'https://models.example/v1?key=1',
    'https://models.example/v1#a',
    'https://models.example/a/../b',
    'https://models.example/%2e%2e/b',
    'https://models.example\\b',
    'https://models.example/a b',
    'file:///tmp/socket',
  ]) {
    assert.throws(() => validateCredential({ ...compatible, base_url }, 'codex'), /base_url/, base_url);
  }
});

test('a rejected value never appears in the message', () => {
  for (const value of ['private-part\nrest', 'private-part\0']) {
    assert.throws(
      () => validateCredential({ mode: 'api-key', value }, 'claude'),
      (error: Error) => !error.message.includes('private-part'),
    );
  }
});

test('a Codex login contains a token and no API key', () => {
  assert.ok(validSubscription(login));
  assert.ok(validSubscription('{"tokens":{"access_token":"synthetic"}}'));
  for (const bad of [
    '',
    'null',
    '[]',
    '{}',
    '{"tokens":null}',
    '{"tokens":{"access_token":""}}',
    '{"tokens":{"access_token":1}}',
    '{"auth_mode":"apikey","tokens":{"access_token":"synthetic"}}',
    '{"OPENAI_API_KEY":"synthetic","tokens":{"access_token":"synthetic"}}',
    '{"tokens":{"access_token":"synthetic"},"OPENAI_API_KEY":"","OPENAI_API_KEY":"synthetic"}',
  ]) {
    assert.equal(validSubscription(bad), false, bad);
  }
});
