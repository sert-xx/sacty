import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import type { Auth } from '@sacty/contracts/config';
import { validSubscription } from '@sacty/domain/job/credential';
import { run } from '@sacty/system/process';
import { excluded } from '@sacty/system/worktree';

export { validSubscription } from '@sacty/domain/job/credential';

/**
 * Resolves a reference when a worker is ready to use the value. The value
 * belongs to that invocation only. Never store it or add it to a snapshot.
 */
export type Secrets = (ref: string) => Promise<string>;

/** Carries neither the reference nor the cause, which could expose the value. */
export class SecretError extends Error {
  constructor() {
    super('認証情報を取得できません。参照名とログイン状態を確認してください');
    this.name = 'SecretError';
  }
}

const maxSecret = 64 * 1024;
const maxSubscription = 256 * 1024;
// Leaves a person enough time to unlock the keychain or 1Password.
const promptTimeoutMs = 120_000;

const envPattern = /^env:[a-zA-Z_][a-zA-Z0-9_]*$/;
const regionPattern = /^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$/;
const urlPattern = /^(https?):\/\/(\[[0-9a-fA-F:.]+\]|[^\s\\?#@/:[\]]+)(?::[0-9]{1,5})?(\/[^\s\\?#]*)?$/;
const unsafeText = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u;

/** Accepts the name of a keychain item, op://vault/item/field or env:NAME. */
export function validRef(ref: string): boolean {
  if (ref.startsWith('op://')) {
    return ref.split('/').length >= 5 && ref.length <= 512 && !unsafeText.test(ref);
  }
  return namePattern.test(ref) || envPattern.test(ref);
}

function decode(data: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

function inherit(names: readonly string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

async function readCommand(
  command: string,
  args: readonly string[],
  variables: readonly string[] = [],
): Promise<string> {
  const result = await run(command, args, {
    env: inherit(['PATH', 'HOME', 'USER', 'TMPDIR', ...variables]),
    maxBytes: maxSecret,
    timeoutMs: promptTimeoutMs,
  });
  if (result.code !== 0) throw new SecretError();
  return decode(result.stdout).replace(/\n$/, '');
}

async function read(ref: string): Promise<string> {
  if (ref.startsWith('env:')) return process.env[ref.slice(4)] ?? '';
  if (ref.startsWith('op://')) {
    const variables = ['OP_ACCOUNT', 'OP_SERVICE_ACCOUNT_TOKEN'];
    return readCommand('op', ['read', '--no-newline', ref], variables);
  }
  return readCommand('security', ['find-generic-password', '-s', 'sacty', '-a', ref, '-w']);
}

export const systemSecret: Secrets = async (ref) => {
  if (!validRef(ref)) throw new SecretError();
  let value: string;
  try {
    value = await read(ref);
  } catch {
    throw new SecretError();
  }
  const multiline = ['\0', '\r', '\n'].some((character) => value.includes(character));
  if (value.trim() === '' || multiline || Buffer.byteLength(value) > maxSecret) {
    throw new SecretError();
  }
  return value;
};

function allowedAuthPath(name: string): boolean {
  const path = normalize(name);
  return (
    path.endsWith('.json') &&
    path.split('/').every((part) => part === 'auth.json' || part === '.codex' || !excluded(part))
  );
}

async function readSubscription(name: string): Promise<string> {
  if (!allowedAuthPath(name)) throw new SecretError();
  const path = join(await realpath(dirname(name)), basename(name));
  if (!allowedAuthPath(path)) throw new SecretError();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > maxSubscription) throw new SecretError();
    const data = await file.readFile();
    // The file can grow after its size was checked.
    if (data.length > maxSubscription) throw new SecretError();
    const text = decode(data);
    if (!validSubscription(text)) throw new SecretError();
    return text;
  } finally {
    await file.close();
  }
}

/** Reads a Codex login. The reference is its path, or empty for the default one. */
export const systemSubscription: Secrets = async (authFile) => {
  try {
    return await readSubscription(authFile || join(homedir(), '.codex', 'auth.json'));
  } catch {
    throw new SecretError();
  }
};

/** Takes a literal host without brackets. Other names are never looked up. */
export function localhost(host: string): boolean {
  return host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'));
}

/** Requires HTTPS except on this host. Rejects credentials, queries and "..". */
export function checkUrl(raw: string): boolean {
  const match = urlPattern.exec(raw);
  if (match === null || unsafeText.test(raw) || !URL.canParse(raw)) return false;
  const [, scheme, host = '', path = ''] = match;
  if (scheme === 'http' && !localhost(host.replace(/^\[|\]$/g, ''))) return false;
  try {
    return !decodeURIComponent(path).includes('..');
  } catch {
    return false;
  }
}

/** The fields of a connection before their values have been checked. */
export type AuthFields = { [Field in keyof Auth]: string };

/** Every provider and mode has its own fields. A misplaced one is an error. */
export function validateAuth(provider: string, auth: AuthFields): asserts auth is Auth {
  if (provider !== 'claude' && provider !== 'codex') {
    throw new Error('provider は claude または codex です');
  }
  const codexLogin = provider === 'codex' && auth.mode === 'subscription';
  if (auth.auth_file && !codexLogin) {
    throw new Error('auth_file は Codex subscription 専用です');
  }
  if (auth.mode !== 'bedrock' && (auth.region || auth.endpoint || auth.mantle_path)) {
    throw new Error('region、endpoint、mantle_path は Bedrock 専用です');
  }
  if (auth.mode !== 'openai-compatible' && auth.base_url) {
    throw new Error('base_url は openai-compatible 専用です');
  }
  if (auth.mode === 'runtime') {
    if (provider !== 'codex' || auth.secret) {
      throw new Error('runtime は実行環境で設定済みの Codex 専用です。secret は指定できません');
    }
    return;
  }
  if (codexLogin) {
    if (auth.secret) {
      throw new Error('認証方式が Codex subscription の場合は secret を省いてください');
    }
    if (auth.auth_file && !allowedAuthPath(auth.auth_file)) {
      throw new Error('auth_file は通常の JSON ファイルを指定してください');
    }
    return;
  }
  if (!validRef(auth.secret ?? '')) {
    throw new Error('secret にキーチェーン項目名、op:// 参照または env:変数名が必要です');
  }
  switch (auth.mode) {
    case 'subscription':
    case 'api-key':
      return;
    case 'bedrock':
      validateBedrock(provider, auth);
      return;
    case 'openai-compatible':
      if (provider !== 'codex' || !checkUrl(auth.base_url ?? '')) {
        throw new Error('接続先には Codex Responses API の安全な base_url が必要です');
      }
      return;
    default:
      throw new Error('対応していない認証方式です');
  }
}

function validateBedrock(provider: string, auth: AuthFields): void {
  if (!regionPattern.test(auth.region ?? '')) {
    throw new Error('接続する Bedrock の region が不正です');
  }
  if (provider === 'claude' && (auth.endpoint || auth.mantle_path)) {
    throw new Error('この endpoint 設定は Claude Code の Bedrock では使えません');
  }
  if (auth.endpoint && auth.endpoint !== 'runtime' && auth.endpoint !== 'mantle') {
    throw new Error('endpoint は runtime または mantle です');
  }
  const knownPath = auth.mantle_path === '/v1' || auth.mantle_path === '/openai/v1';
  if (auth.mantle_path && (auth.endpoint !== 'mantle' || !knownPath)) {
    throw new Error('mantle_path は mantle の /v1 または /openai/v1 です');
  }
}
