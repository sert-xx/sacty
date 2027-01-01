const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;

/** Accepts owner/name on GitHub. */
export function validRepository(name: string): boolean {
  return repositoryPattern.test(name) && !name.includes('..') && !name.endsWith('/.');
}

/** Compare validated repository identities. An invalid URL never grants access. */
export function sameRepository(left: string, right: string): boolean {
  try {
    return parseGitUrl(left).key === parseGitUrl(right).key;
  } catch {
    return false;
  }
}

/** A remote repository. Every field is safe to store and to show. */
export interface GitUrl {
  /** The value for Git. The host is lower-case and a default port is left out. */
  url: string;
  transport: 'https' | 'ssh';
  /** Selects the credentials. It includes a port other than the default one. */
  host: string;
  /** The repository as owner/name. Only for github.com. */
  github?: string;
  /** Equal keys name the same repository. Different keys can still name one. */
  key: string;
}

const maxLength = 2048;

// Both give the user, the host with its port, and the path. The text is not read
// with the URL class, because that repairs what Git would understand differently.
const urlPattern = /^(?:https|ssh):\/\/(?:([^/]*)@)?([^/@]*)(.*)$/;
const scpPattern = /^([^/:@]+)@([^/:@]*):(.*)$/;

const userPattern = /^[a-z0-9_][a-z0-9_.-]{0,31}$/i;
const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const pathPattern = /^(?:[\w.~+@=,/-]|%[\da-f]{2})*$/i;
const unsafePart = /[\p{C}\p{Zl}\p{Zp}/\\%]/u;

/**
 * The only reader for the URL of a repository. An ambiguous form is rejected
 * instead of repaired. An error never repeats the text, which can hold a token.
 * Whether the repository may be used is a separate decision of the caller.
 */
export function parseGitUrl(text: string): GitUrl {
  if (text.length > maxLength || !/^[!-~]*$/.test(text)) {
    throw new Error('Git の URL は空白と全角文字を含まない2048文字以内で指定してください');
  }
  const match = urlPattern.exec(text) ?? scpPattern.exec(text);
  if (match === null) throw wrongForm(text);
  const [, user, address = '', written = ''] = match;
  const transport = text.startsWith('https://') ? 'https' : 'ssh';
  const scp = !text.startsWith(`${transport}://`);
  if (user !== undefined && (transport === 'https' || !userPattern.test(user))) {
    throw new Error(
      'Git の URL に認証情報は書けません。@ より前を除いてください。SSH では git@ のようにユーザー名だけを指定できます',
    );
  }

  const host = parseHost(address, transport === 'https' ? 443 : 22);
  const path = written.replace(/\/$/, '');
  const name = repositoryName(path, scp);
  const login = user === undefined ? '' : `${user}@`;
  const origin = `${transport}://${login}${host}`;
  const url = scp ? `${login}${host}:${path}` : origin + path;
  if (host === 'github.com') {
    if (!validRepository(name)) {
      throw new Error(
        'GitHub の URL は https://github.com/所有者/リポジトリ の形で指定してください。ブランチやフォルダーは含めません',
      );
    }
    return { url, transport, host, github: name, key: `${host}/${name.toLowerCase()}` };
  }
  // Without a leading slash, the path starts at the home directory of the user.
  const relative = scp && !path.startsWith('/');
  return { url, transport, host, key: relative ? `${login}${host}:${name}` : `${origin}/${name}` };
}

// GitHub also answers SSH on this host, for networks that block the usual port.
const githubSsh =
  /^(?:ssh:\/\/(?:[^@/]*@)?ssh\.github\.com(?::\d+)?\/|[^@/]*@ssh\.github\.com:)([^/]+\/[^/]+)$/;

/**
 * The repository on GitHub that a URL leads to, as owner/name, also through the
 * second host for SSH. The keys stay different, because a permission for one host
 * must not open a connection to the other. So use this to refuse, never to permit.
 */
export function onGitHub({ github, key }: GitUrl): string | undefined {
  return github ?? githubSsh.exec(key)?.[1];
}

/**
 * The only reader for an entry of `git_access.repositories`, both for the check
 * of the settings and for the permission. An entry that ends with a slash covers
 * everything below it. The result tells whether a repository is covered.
 */
export function parseGitScope(text: string): (repository: GitUrl) => boolean {
  if (!text.endsWith('/')) {
    const { key } = parseGitUrl(text);
    return (repository) => repository.key === key;
  }
  // The key of any repository below the slash starts with the key of the entry.
  const start = parseGitUrl(`${text}x`).key.slice(0, -1);
  return (repository) => repository.key.startsWith(start);
}

/**
 * The only reader for an entry of `git_access.proposals`. Unlike above, a slash
 * at the end is an error, because the entry would look like a wider permission.
 */
export function parseGitProposal(text: string): GitUrl {
  if (text.endsWith('/')) {
    throw new Error(
      '登録した Git の URL を1件ずつ指定してください。末尾の / で、その下をまとめて許可することはできません',
    );
  }
  return parseGitUrl(text);
}

function wrongForm(text: string): Error {
  if (text.startsWith('http://')) {
    return new Error('Git の URL に http:// は使えません。https:// を指定してください');
  }
  return new Error(
    'Git の URL は https://、ssh://、git@ホスト:パス のいずれかの形で指定してください。手元のパスは使えません',
  );
}

function parseHost(address: string, standard: number): string {
  const [name = '', digits, ...rest] = address.split(':');
  const host = name.toLowerCase();
  const named = host.length <= 253 && host.split('.').every((part) => labelPattern.test(part));
  const port = digits === undefined ? standard : /^\d{1,5}$/.test(digits) ? Number(digits) : 0;
  if (!named || rest.length > 0 || port < 1 || port > 65535) {
    throw new Error('Git の URL のホスト名とポートを確認してください');
  }
  return port === standard ? host : `${host}:${port}`;
}

/** The decoded path without its first slash and the .git suffix. */
function repositoryName(path: string, scp: boolean): string {
  // Git decodes a percent sign only in the URL forms.
  if (!pathPattern.test(path) || (scp && path.includes('%'))) throw wrongPath();
  const parts = path.replace(/^\//, '').split('/').map(decodePart);
  const name = parts.join('/').replace(/\.git$/, '');
  if (name.startsWith('-') || name.split('/').some((part) => /^\.{0,2}$/.test(part))) throw wrongPath();
  return name;
}

function decodePart(part: string): string {
  let text: string;
  try {
    text = decodeURIComponent(part);
  } catch {
    throw wrongPath();
  }
  if (unsafePart.test(text)) throw wrongPath();
  return text;
}

function wrongPath(): Error {
  return new Error(
    'Git の URL のパスを確認してください。リポジトリまでを指定し、? や # から後ろと、.. は含めないでください',
  );
}
