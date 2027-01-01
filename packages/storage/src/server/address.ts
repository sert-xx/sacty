import { StoreError } from '@sacty/contracts/store';

export type ServerDriver = 'postgres' | 'mysql';

export interface Tls {
  /** `none` encrypts without checking who answers, `ca` accepts any host name. */
  readonly verify: 'none' | 'ca' | 'full';
  /** The file with the certificate of the authority, if it is not publicly trusted. */
  readonly root?: string;
}

/** Everything needed to connect. The drivers must not fill in anything from their environment. */
export interface Address {
  /** An absolute path selects a Unix socket. */
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  /** Undefined for an unencrypted connection. */
  readonly tls: Tls | undefined;
}

/** By the names of libpq, whatever the notation. */
type Parts = Map<string, string>;

const schemes: Record<ServerDriver, readonly string[]> = {
  postgres: ['postgres', 'postgresql'],
  mysql: ['mysql'],
};
const defaultPorts: Record<ServerDriver, string> = { postgres: '5432', mysql: '3306' };

/**
 * Accepts `postgres://` and `mysql://` URLs, the keyword notation of libpq, and
 * `user:password@tcp(host:port)/db` or `user:password@unix(/path)/db` for MySQL.
 * Rejects what is missing or unknown instead of guessing it.
 */
export function parseAddress(driver: ServerDriver, dsn: string): Address {
  try {
    const other = driver === 'postgres' ? parseKeywords : parseNetworkAddress;
    return complete(driver, parseUrl(driver, dsn) ?? other(dsn));
  } catch {
    // The original error may quote a part of the connection string.
    throw new StoreError('address');
  }
}

function put(parts: Parts, name: string, value: string): void {
  if (parts.has(name)) throw new Error('duplicate');
  parts.set(name, value);
}

function putQuery(parts: Parts, query: string | undefined): void {
  for (const [name, value] of new URLSearchParams(query)) put(parts, name, value);
}

// The URL class rejects a URL with a user but without a host, which is the
// usual notation for a socket.
const url =
  /^(?<scheme>[a-z]+):\/\/(?<user>[^:@/?#]+)(?::(?<password>[^@/?#]*))?@(?<host>\[[\da-fA-F:.]+\]|[^:@/?#[\]]*)(?::(?<port>\d+))?\/(?<dbname>[^/?#]+)(?:\?(?<query>[^#]*))?$/;

function parseUrl(driver: ServerDriver, dsn: string): Parts | undefined {
  const groups = url.exec(dsn)?.groups;
  if (groups === undefined || !schemes[driver].includes(groups.scheme)) return undefined;
  const parts: Parts = new Map();
  for (const name of ['user', 'password', 'host', 'port', 'dbname']) {
    if (groups[name]) put(parts, name, decodeURIComponent(groups[name]));
  }
  putQuery(parts, groups.query);
  return parts;
}

function parseKeywords(dsn: string): Parts {
  const pair = /\s*([a-z_]+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|((?:[^\s'\\]|\\.)*))(?:\s+|$)/sy;
  const parts: Parts = new Map();
  while (pair.lastIndex < dsn.length) {
    const match = pair.exec(dsn);
    if (match === null) throw new Error('syntax');
    put(parts, match[1], (match[2] ?? match[3]).replace(/\\(.)/gs, '$1'));
  }
  return parts;
}

const networkAddress =
  /^(?<user>[^:@/]+)(?::(?<password>.*))?@(?<network>tcp|unix)\((?<address>[^()]+)\)\/(?<dbname>[^/?]+)(?:\?(?<query>.*))?$/s;

/** Unlike in a URL, the password is written as it is. */
function parseNetworkAddress(dsn: string): Parts {
  const groups = networkAddress.exec(dsn)?.groups;
  if (groups === undefined) throw new Error('syntax');
  const { user, password, network, address, dbname, query } = groups;
  const parts: Parts = new Map([
    ['user', user],
    ['dbname', dbname],
  ]);
  if (password) parts.set('password', password);
  if (network === 'unix') {
    if (!address.startsWith('/')) throw new Error('socket');
    parts.set('host', address);
  } else {
    const match = /^(\[[\da-fA-F:.]+\]|[^:/]+)(?::(\d+))?$/.exec(address);
    if (match === null) throw new Error('host');
    parts.set('host', match[1]);
    if (match[2]) parts.set('port', match[2]);
  }
  putQuery(parts, query);
  return parts;
}

function complete(driver: ServerDriver, parts: Parts): Address {
  const take = (name: string): string | undefined => {
    const value = parts.get(name);
    parts.delete(name);
    return value;
  };
  const host = (take('host') ?? '').replace(/^\[(.*)\]$/, '$1');
  const port = take('port') ?? defaultPorts[driver];
  const user = take('user');
  const database = take('dbname');
  const password = take('password') ?? '';
  const socket = host.startsWith('/');
  const local = socket || ['localhost', '127.0.0.1', '::1'].includes(host);
  // Until MySQL has cached a password, for example after a restart, it needs encryption or a public
  // key that nobody has verified. So a local connection is encrypted too. Only there, the default
  // accepts the certificate that the server has created for itself.
  const tls =
    driver === 'postgres'
      ? postgresTls(take('sslmode') ?? (local ? 'disable' : 'verify-full'), take('sslrootcert'))
      : mysqlTls(take('tls') ?? (local ? 'skip-verify' : 'true'));
  if (driver === 'mysql' && (take('charset') ?? 'utf8mb4') !== 'utf8mb4') throw new Error('charset');
  // An option without effect could be one that the user relies on.
  if (parts.size > 0) throw new Error('unknown');
  if (!host || !user || !database || (!socket && /[\s,/]/.test(host))) throw new Error('missing');
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('port');
  return { host, port: Number(port), user, password, database, tls: socket ? undefined : tls };
}

/** Without `allow` and `prefer`, which silently continue without encryption. */
function postgresTls(mode: string, root: string | undefined): Tls | undefined {
  switch (mode) {
    case 'disable':
      return undefined;
    case 'require':
      // As in libpq, a given authority is always checked.
      return root === undefined ? { verify: 'none' } : { verify: 'ca', root };
    case 'verify-ca':
      return { verify: 'ca', root };
    case 'verify-full':
      return { verify: 'full', root };
    default:
      throw new Error('sslmode');
  }
}

/** Without `preferred`, which silently continues without encryption. */
function mysqlTls(mode: string): Tls | undefined {
  switch (mode) {
    case 'false':
      return undefined;
    case 'skip-verify':
      return { verify: 'none' };
    case 'true':
      return { verify: 'full' };
    default:
      throw new Error('tls');
  }
}
