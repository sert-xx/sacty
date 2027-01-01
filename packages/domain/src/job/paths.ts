import { byteLength, maxPath } from './limits.js';

const protectedNames: ReadonlySet<string> = new Set([
  '.git',
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.claude',
  '.codex',
  '.agents',
  '.sacty-v2',
  '.mcp.json',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.credentials.json',
  'auth.json',
  'credentials',
  'credentials.json',
  '.git-credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_ed448',
  'id_xmss',
  'id_ecdsa_sk',
  'id_ed25519_sk',
]);

/** Folders with settings, credentials, task data or rules. Only their own readers may open them. */
const settingsFolders: ReadonlySet<string> = new Set(['.sacty', '.kouba']);

const protectedExtension = /\.(?:key|pem|p12|pfx|ppk|jks|keystore|der)$/;
const unsafeCharacters = /[\p{Cc}\p{Bidi_Control}\u2028\u2029\\:]/u;

// Some filesystems ignore letter case and trailing dots and spaces.
function foldedParts(name: string): string[] {
  return name
    .toLowerCase()
    .split('/')
    .map((part) => {
      let end = part.length;
      while (end > 0 && (part[end - 1] === ' ' || part[end - 1] === '.')) end--;
      return part.slice(0, end);
    });
}

function protectedPart(part: string): boolean {
  return (
    protectedNames.has(part) ||
    part.startsWith('.env') ||
    part.endsWith('.env') ||
    part.includes('.env.') ||
    protectedExtension.test(part)
  );
}

/**
 * Checked before opening any file. Control files are also excluded so that a
 * checkout cannot select a provider, a hook or an MCP server at startup.
 */
export function excluded(name: string): boolean {
  return foldedParts(name).some(protectedPart);
}

/**
 * Also keeps the settings folders out of snapshots and results. `excluded`
 * judges paths supplied by the operator too, and those must stay readable.
 */
export function excludedSource(name: string): boolean {
  return foldedParts(name).some((part) => settingsFolders.has(part) || protectedPart(part));
}

/** A relative path that stays inside its root and names no protected file. */
export function safePath(name: string): boolean {
  // Lone surrogates cannot be represented in a file name without loss.
  if (/\p{Surrogate}/u.test(name) || unsafeCharacters.test(name) || byteLength(name) > maxPath) return false;
  // The trailing dot rule also covers "." and "..".
  const plain = (part: string): boolean => part !== '' && byteLength(part) <= 240 && !/[ .]$/.test(part);
  return name.split('/').every(plain) && !excluded(name);
}

/** A path that may be sent to a worker or returned by one. */
export function safeSource(name: string): boolean {
  return safePath(name) && !excludedSource(name);
}

export function within(name: string, root: string): boolean {
  return name === root || name.startsWith(`${root}/`);
}

/** Allows inspection only. It never implies that the file may be edited. */
export function inSources(name: string, scope: readonly string[] = []): boolean {
  return safeSource(name) && (scope.length === 0 || scope.some((root) => within(name, root)));
}

/** Omitting the list selects the whole project. An empty list is therefore ambiguous. */
export function validateSourcePaths(names: readonly string[] | undefined): void {
  if (names === undefined) return;
  if (names.length === 0 || names.length > 64) {
    throw new Error('source_paths は1〜64件です。全体を送る場合は項目を省略してください');
  }
  if (new Set(names).size !== names.length || !names.every(safeSource)) {
    throw new Error('source_paths に重複のない安全な相対パスを指定してください');
  }
}
