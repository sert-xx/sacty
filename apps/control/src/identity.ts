import { createHash, timingSafeEqual } from 'node:crypto';

import type { Creator } from '@sacty/contracts/task';

import { localCreator, oidcCreator, serviceCreator } from './identity/creator.js';
import { AccessError, checkSource, type GateRequest, headerValues, isRead } from './identity/request.js';
import { type AuthSettings, checkAuth } from './identity/settings.js';

export { AccessError, type GateRequest } from './identity/request.js';
export { type AuthOptions, type AuthSettings, resolveAuth } from './identity/settings.js';

/**
 * Decides who sent a request. Every method throws an AccessError on rejection,
 * and none reads the body, writes a response or keeps any state.
 */
export interface Gate {
  /** Whether the additional token for administration has been set up. */
  readonly manage: boolean;
  /** Only for the static files of the console. Use authenticate for all else. */
  page(request: GateRequest): void;
  authenticate(request: GateRequest): Creator;
  /** For /api/admin/. Requires the additional token as well as the caller. */
  authenticateAdmin(request: GateRequest): Creator;
}

const tokenHeader = 'x-kouba-token';
const adminHeader = 'x-kouba-admin';
const subjectHeader = 'x-sacty-subject';
const nameHeader = 'x-sacty-name';
const proofHeader = 'x-sacty-proxy-token';

/** Throws if the settings are incomplete. There is no weaker mode to fall back to. */
export function createGate(settings: AuthSettings): Gate {
  checkAuth(settings);
  const identify = createIdentify(settings);
  const admin = settings.admin === undefined ? undefined : fingerprint(settings.admin);

  function authenticate(request: GateRequest): Creator {
    checkSource(request, settings, false);
    return identify(request);
  }

  return {
    manage: admin !== undefined,
    page(request) {
      checkSource(request, settings, true);
      // The console has to load before a person can enter a token in it. With a
      // proxy, everyone has already logged in.
      if (settings.mode === 'oidc-proxy' || !isRead(request)) identify(request);
    },
    authenticate,
    authenticateAdmin(request) {
      const creator = authenticate(request);
      if (admin === undefined || !carries(request, adminHeader, admin)) {
        throw new AccessError(403, '規約管理用の認証が必要です');
      }
      return creator;
    },
  };
}

function createIdentify(settings: AuthSettings): (request: GateRequest) => Creator {
  if (settings.mode === 'oidc-proxy') {
    const { issuer } = settings;
    const proof = fingerprint(settings.proof);
    return (request) => {
      if (!carries(request, proofHeader, proof)) {
        throw new AccessError(403, '認証の入口から接続してください');
      }
      if (hasAny(request, ['authorization', tokenHeader])) {
        throw new AccessError(401, 'ログインと接続トークンは併用できません');
      }
      const subjects = headerValues(request, subjectHeader);
      return oidcCreator(issuer, subjects, headerValues(request, nameHeader));
    };
  }

  const local = settings.mode === 'local';
  // Behind an HTTPS entry, Authorization can belong to that entry.
  const header = local ? 'authorization' : tokenHeader;
  const expected = fingerprint(local ? `Bearer ${settings.token}` : settings.token);
  const creator = local ? localCreator : serviceCreator;
  return (request) => {
    // Ignoring these would hide a proxy that was set up without its mode.
    if (hasAny(request, [subjectHeader, nameHeader, proofHeader])) {
      throw new AccessError(403, 'この起動設定では、入口が確認した利用者を受け付けません');
    }
    if (!carries(request, header, expected)) {
      throw new AccessError(
        401,
        local ? '起動時に表示された URL から接続してください' : '接続トークンを確認してください',
      );
    }
    return { ...creator };
  };
}

function hasAny(request: GateRequest, names: readonly string[]): boolean {
  return names.some((name) => headerValues(request, name).length > 0);
}

/** Requires exactly one value and compares it in constant time. */
function carries(request: GateRequest, name: string, expected: Buffer): boolean {
  const values = headerValues(request, name);
  const [value = ''] = values;
  return values.length === 1 && timingSafeEqual(fingerprint(value), expected);
}

/** Gives values of any length the same size, as a constant-time comparison needs. */
function fingerprint(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}
