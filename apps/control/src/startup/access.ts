import { isIPv6 } from 'node:net';

import { ApplicationError, callPort } from '@sacty/application/errors';
import { localhost, type Secrets } from '@sacty/config/secrets';
import { newId } from '@sacty/contracts/digest';

import { type AuthSettings, createGate, type Gate, resolveAuth } from '../identity.js';

export interface AccessOptions {
  /** A host and a port. */
  listen: string;
  /** The public HTTPS origin. Empty for use on this machine only. */
  origin: string;
  /** References, never values. Empty if not set. */
  tokenRef: string;
  adminRef: string;
}

export interface Address {
  host: string;
  port: number;
}

export interface Access {
  mode: AuthSettings['mode'];
  gate: Gate;
  address: Address;
  /** Where a person opens the console, given the address that is really in use. */
  url: (bound: Address) => string;
}

/**
 * Decides who can connect and where. An incomplete setup is an error, never a
 * reason to continue with another mode.
 */
export async function resolveAccess(
  options: AccessOptions,
  env: NodeJS.ProcessEnv,
  secret: Secrets,
): Promise<Access> {
  const { origin, tokenRef, adminRef } = options;
  const local = origin === '' && !env.SACTY_AUTH_MODE;
  // Only a token of this start is shown. A fixed one would remain in logs.
  const generated = local && tokenRef === '' ? newId() + newId() : undefined;
  const settings = await callPort(async () =>
    resolveAuth(env, {
      origin,
      token: tokenRef === '' ? generated : await secret(tokenRef),
      admin: adminRef === '' ? undefined : await secret(adminRef),
    }),
  );
  const address = parseAddress(options.listen);
  checkAddress(settings, address);
  return {
    mode: settings.mode,
    gate: await callPort(async () => createGate(settings)),
    address,
    url: (bound) => {
      if (settings.mode !== 'local') return `${settings.origin}/`;
      const host = isIPv6(bound.host) ? `[${bound.host}]` : bound.host;
      return `http://${host}:${bound.port}/${generated === undefined ? '' : `#key=${generated}`}`;
    },
  };
}

function parseAddress(text: string): Address {
  const [, ip6, name, digits] = /^(?:\[([0-9a-fA-F:.]+)\]|([^\s:[\]]+)):([0-9]{1,5})$/.exec(text) ?? [];
  const host = ip6 ?? name;
  const port = Number(digits);
  if (host === undefined || port > 65_535) {
    throw new ApplicationError(
      'invalid',
      '待ち受け先は 127.0.0.1:4780 のように、アドレスとポートで指定してください',
    );
  }
  return { host, port };
}

function checkAddress(settings: AuthSettings, { host }: Address): void {
  if (settings.mode !== 'service') {
    checkLoopback(host);
  } else if (host !== '0.0.0.0' || settings.token === '') {
    throw new ApplicationError(
      'invalid',
      'サービス用の入口には 0.0.0.0:ポート と -token-ref を指定してください',
    );
  }
}

/** With OIDC as well, because only the proxy beside this process may connect. */
export function checkLoopback(host: string): void {
  if (!localhost(host)) {
    throw new ApplicationError('invalid', '待ち受け先にはループバックアドレスを指定してください');
  }
}
