import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import type { Credential } from '@sacty/contracts/job';
import { fail } from '@sacty/domain/job';
import { safeModelUrl } from '@sacty/domain/job/credential';
import { parse } from 'smol-toml';

import type { Run } from '../server/attempt.js';
import { withStatus } from '../usage.js';
import { isRecord } from '../sources/query.js';

/** No configuration text, path or variable name may reach the task through this error. */
export class MissingConnection extends Error {
  constructor() {
    super('実行環境の Codex 接続を使えません。HOME、CODEX_HOME、接続設定とログイン状態を確認してください。');
  }
}

/**
 * The image supplies the connection. Keep CLI state in the task's own home and
 * forward only the variable of the selected provider, never the entire container
 * environment. No project file or request gets to name a variable.
 */
export async function runtimeConnection(source: NodeJS.ProcessEnv): Promise<Record<string, string>> {
  try {
    const { HOME, CODEX_HOME } = source;
    if (!HOME || !isAbsolute(HOME) || (CODEX_HOME !== undefined && !isAbsolute(CODEX_HOME))) {
      throw new MissingConnection();
    }
    const env: Record<string, string> = { HOME };
    if (CODEX_HOME) env.CODEX_HOME = CODEX_HOME;
    const directory = CODEX_HOME ?? join(HOME, '.codex');
    const file = join(directory, 'config.toml');
    const config = (await regular(file)) ? parse(await readFile(file, 'utf8')) : {};
    const selected = config.model_provider;
    if (selected === undefined || selected === 'openai') {
      // The CLI is responsible for login and refresh.
      if (source.CODEX_API_KEY) env.CODEX_API_KEY = source.CODEX_API_KEY;
      else if (!(await regular(join(directory, 'auth.json')))) throw new MissingConnection();
    } else {
      const providers = config.model_providers;
      if (typeof selected !== 'string' || !isRecord(providers) || !Object.hasOwn(providers, selected)) {
        throw new MissingConnection();
      }
      const provider = providers[selected];
      if (!isRecord(provider) || typeof provider.base_url !== 'string' || !safeModelUrl(provider.base_url)) {
        throw new MissingConnection();
      }
      // Unsupported authentication must not degrade to a request with missing headers.
      if (
        ['env_http_headers', 'http_headers', 'experimental_bearer_token', 'auth'].some((name) =>
          Object.hasOwn(provider, name),
        )
      )
        throw new MissingConnection();
      // A provider with no env_key may be an already authenticated local proxy.
      const key = provider.env_key;
      if (key !== undefined) {
        if (
          typeof key !== 'string' ||
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
          /^(?:PATH|HOME|CODEX_HOME|TMPDIR|NODE_.*|GIT_.*|PYTHON.*|LD_.*|DYLD_.*|LANG|CI|NO_COLOR|__proto__|BASH_ENV|ENV|SHELL|IFS|ZDOTDIR)$/i.test(
            key,
          )
        ) {
          throw new MissingConnection();
        }
        const value = source[key];
        if (!value?.trim() || /[\r\n]/.test(value)) throw new MissingConnection();
        env[key] = value;
      }
    }
    return env;
  } catch {
    throw new MissingConnection();
  }
}

/** Screen both the original login and any replacement written during CLI refresh. */
export async function runtimeLogin(env: NodeJS.ProcessEnv): Promise<Credential | undefined> {
  if (!env.HOME) throw new MissingConnection();
  const path = join(env.CODEX_HOME ?? join(env.HOME, '.codex'), 'auth.json');
  try {
    if (!(await regular(path))) return undefined;
    const value = await readFile(path, 'utf8');
    const login: unknown = JSON.parse(value);
    if (!isRecord(login)) throw new MissingConnection();
    return { mode: 'subscription', value };
  } catch {
    throw new MissingConnection();
  }
}

// Capture the operator's connection before the first stage, including a verification.
// Login refresh and CLI caches are deliberately outside the fingerprint.
async function fingerprint(source: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (!source.HOME && !source.CODEX_HOME) return undefined;
  const directory = source.CODEX_HOME ?? join(source.HOME ?? '', '.codex');
  if (!isAbsolute(directory)) return undefined;
  const hash = createHash('sha256').update(directory);
  try {
    for (const name of ['config.toml', 'AGENTS.md', 'AGENTS.override.md', 'hooks.json']) {
      const path = join(directory, name);
      if (await regular(path))
        hash.update(name).update(
          createHash('sha256')
            .update(await readFile(path))
            .digest(),
        );
    }
    return hash.digest('hex');
  } catch {
    return undefined;
  }
}

export async function bindRuntimeConnection(run: Run, source: NodeJS.ProcessEnv): Promise<Run> {
  const first = await fingerprint(source);
  return async (request, ...rest) => {
    if (request.credential?.mode !== 'runtime') return run(request, ...rest);
    const changed = () =>
      fail(
        'context',
        '実行環境の Codex 接続設定または指示が変わりました。実行環境を確認し、作り直してください。',
      );
    if (!first || first !== (await fingerprint(source))) return withStatus(request, changed(), 'unstarted');
    const result = await run(request, ...rest);
    return first === (await fingerprint(source)) ? result : { ...changed(), usage: result.usage };
  };
}

async function regular(file: string): Promise<boolean> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new MissingConnection();
    return true;
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return false;
    throw error;
  }
}
