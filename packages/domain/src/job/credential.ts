import type { Agent } from '@sacty/contracts/config';
import type { Credential } from '@sacty/contracts/job';
import { parseJson } from '@sacty/contracts/json';

import { isObject } from '../policy/shape.js';
import { byteLength } from './files.js';
import { isAgent, isCredential } from './wire.js';

const maxCredential = 256 * 1024;
const modelName = /^[a-zA-Z0-9][a-zA-Z0-9./:_-]{0,255}$/;
const regionName = /^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$/;

export function validateAgent(value: unknown): asserts value is Agent {
  if (!isAgent(value)) throw new Error('担当の指定が不正です');
  const { provider, model = '', max_turns: turns = 0 } = value;
  if (model !== '' && !modelName.test(model)) throw new Error('モデル名が不正です');
  if (turns < 0 || turns > 100 || (turns !== 0 && provider !== 'claude')) {
    throw new Error('max_turns は Claude Code 専用です。1〜100 の整数を指定してください');
  }
}

// The value must never appear in a message, not even in part.
function unavailable(): Error {
  return new Error('認証情報を取得できません。参照名とログイン状態を確認してください');
}

function absent(field: unknown): boolean {
  return field === undefined || field === null || field === '';
}

/**
 * Whether the text is a ChatGPT login of the Codex CLI. An API key in it would
 * be used instead, and billed differently.
 */
export function validSubscription(content: string): boolean {
  let login: unknown;
  try {
    login = parseJson(content);
  } catch {
    return false;
  }
  if (!isObject(login) || !absent(login.OPENAI_API_KEY)) return false;
  if (!absent(login.auth_mode) && login.auth_mode !== 'chatgpt') return false;
  const tokens = login.tokens;
  return isObject(tokens) && typeof tokens.access_token === 'string' && tokens.access_token !== '';
}

/** Plain HTTP is limited to this host. */
export function safeModelUrl(raw: string): boolean {
  // The parser rewrites dot segments and drops some characters, so the raw text
  // is checked. It must contain no user name, query or fragment.
  if (!/^https?:\/\/[^\s\p{Cc}\\/?#@]+(?:\/[^\s\p{Cc}\\?#]*)?$/iu.test(raw)) return false;
  if (raw.includes('..') || /%2e/i.test(raw) || !URL.canParse(raw)) return false;
  const { protocol, hostname } = new URL(raw);
  if (protocol === 'https:') return true;
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

/**
 * Checks the value together with its connection. Settings that belong to
 * another mode are rejected, because the worker would silently ignore them.
 */
export function validateCredential(value: unknown, provider: string): asserts value is Credential {
  if (!isCredential(value)) throw unavailable();
  if (value.mode === 'runtime') {
    if (
      provider !== 'codex' ||
      value.value !== '' ||
      Object.keys(value).some((key) => key !== 'mode' && key !== 'value')
    )
      throw unavailable();
    return;
  }
  if (value.value === '' || byteLength(value.value) > maxCredential) {
    throw unavailable();
  }
  const { mode, value: secret, base_url: url = '', region = '', endpoint = '', mantle_path: path = '' } = value;
  if (provider !== 'claude' && provider !== 'codex') throw new Error('provider は claude または codex です');
  const login = provider === 'codex' && mode === 'subscription';
  if (login ? !validSubscription(secret) : /[\0\r\n]/.test(secret)) throw unavailable();
  if (mode !== 'bedrock' && (region !== '' || endpoint !== '' || path !== '')) {
    throw new Error('指定した項目は Bedrock 専用です');
  }
  if (mode !== 'openai-compatible' && url !== '') throw new Error('base_url は openai-compatible 専用です');
  if (mode === 'openai-compatible' && (provider !== 'codex' || !safeModelUrl(url))) {
    throw new Error('接続先には Codex Responses API の安全な base_url が必要です');
  }
  if (mode === 'bedrock') checkBedrock(provider, region, endpoint, path);
}

function checkBedrock(provider: string, region: string, endpoint: string, path: string): void {
  if (!regionName.test(region)) throw new Error('接続する Bedrock の region が不正です');
  if (provider === 'claude' && (endpoint !== '' || path !== '')) {
    throw new Error('この endpoint 設定は Claude Code の Bedrock では使えません');
  }
  if (!['', 'runtime', 'mantle'].includes(endpoint)) {
    throw new Error('endpoint は runtime または mantle です');
  }
  if (path !== '' && (endpoint !== 'mantle' || (path !== '/v1' && path !== '/openai/v1'))) {
    throw new Error('mantle_path は mantle の /v1 または /openai/v1 です');
  }
}
