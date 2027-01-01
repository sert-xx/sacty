import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { checkUrl, localhost } from '@sacty/config/secrets';

/** How callers are recognized. It is fixed at startup and never falls back. */
export type AuthSettings =
  /** One person on this machine, with the token from the startup URL. */
  | { mode: 'local'; token: string; admin?: string | undefined }
  /** One token shared behind an HTTPS entry. It does not identify a person. */
  | { mode: 'service'; origin: string; token: string; admin?: string | undefined }
  /** People who logged in at an OIDC proxy that runs beside this process. */
  | {
      mode: 'oidc-proxy';
      origin: string;
      issuer: string;
      /** The secret by which the proxy proves that it sent a request. */
      proof: string;
      admin?: string | undefined;
    };

/** Values that the start command has already resolved. */
export interface AuthOptions {
  /** The public HTTPS origin. Absent for use on this machine only. */
  origin?: string | undefined;
  /** The access token. Must be absent with an OIDC proxy. */
  token?: string | undefined;
  admin?: string | undefined;
}

const minSecret = 24;
const maxProof = 4 * 1024;
const secretPattern = /^[\x21-\x7e][\x20-\x7e]*[\x21-\x7e]$/;

/** Reads the shared file once. A new proof takes effect after a restart. */
export async function resolveAuth(env: NodeJS.ProcessEnv, options: AuthOptions): Promise<AuthSettings> {
  const { SACTY_AUTH_MODE: mode = '', SACTY_OIDC_ISSUER: issuer = '', SACTY_PROXY_TOKEN_FILE: file = '' } = env;
  const { origin = '', token = '', admin } = options;
  if (mode === 'oidc-proxy') {
    if (token !== '') throw new Error('oidc-proxy では接続トークンを併用できません');
    return { mode, origin, issuer, proof: await readProof(file), admin };
  }
  if (mode !== '') throw new Error('SACTY_AUTH_MODE に指定できるのは oidc-proxy だけです');
  if (issuer !== '' || file !== '') {
    throw new Error('OIDC の設定には SACTY_AUTH_MODE=oidc-proxy も必要です');
  }
  return origin === '' ? { mode: 'local', token, admin } : { mode: 'service', origin, token, admin };
}

export function checkAuth(settings: AuthSettings): void {
  if (settings.mode !== 'local' && !isPublicOrigin(settings.origin)) {
    throw new Error('公開先にはパスを含まない HTTPS オリジンが必要です');
  }
  if (settings.mode === 'oidc-proxy' && !isIssuer(settings.issuer)) {
    throw new Error('SACTY_OIDC_ISSUER には発行元の HTTPS の URL が必要です');
  }
  const secret = settings.mode === 'oidc-proxy' ? settings.proof : settings.token;
  if (!isSecret(secret)) {
    const subject = settings.mode === 'oidc-proxy' ? 'プロキシの証明' : '接続トークン';
    throw new Error(`${subject}には24文字以上の英数字か記号が必要です`);
  }
  const { admin } = settings;
  if (admin !== undefined && (!isSecret(admin) || admin === secret)) {
    throw new Error('管理用には通常と異なる24文字以上のトークンが必要です');
  }
}

function isSecret(value: string): boolean {
  return value.length >= minSecret && secretPattern.test(value);
}

function isIssuer(issuer: string): boolean {
  return issuer.startsWith('https://') && checkUrl(issuer);
}

/** Requires the exact text that a browser sends as the origin. */
function isPublicOrigin(origin: string): boolean {
  if (!URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (
    url.protocol === 'https:' &&
    url.origin === origin &&
    !origin.includes('*') &&
    !localhost(url.hostname.replace(/^\[|\]$/g, ''))
  );
}

async function readProof(path: string): Promise<string> {
  try {
    if (!isAbsolute(path)) throw new Error('not absolute');
    // Links are followed, because mounted secrets are often links. O_NONBLOCK
    // keeps a named pipe from waiting for a writer.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      const exposed = (info.mode & 0o007) !== 0;
      if (!info.isFile() || info.size > maxProof || exposed) throw new Error('unsuitable');
      return (await file.readFile('utf8')).replace(/\n$/, '');
    } finally {
      await file.close();
    }
  } catch {
    // The cause can contain the path, which is not for logs.
    throw new Error('SACTY_PROXY_TOKEN_FILE には、所有者とグループ以外が読めないファイルの絶対パスが必要です');
  }
}
