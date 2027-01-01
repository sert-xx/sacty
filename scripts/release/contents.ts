import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Entry } from './archive.js';

const product = 'sacty-v2';
export const manifestName = 'RELEASE.json';
export const sumsName = 'SHA256SUMS';

/** source はビルドからやり直せる。ready は展開しただけで起動できる。 */
export const kinds = ['source', 'ready'] as const;
export type Kind = (typeof kinds)[number];

/** どのコミットから作ったか。 */
export interface Origin {
  version: string;
  commit: string;
  /** コミットの日時。UNIX 時間の秒。 */
  committed: number;
}

/** 配布物の直下に置く記録。 */
export interface Manifest extends Origin {
  name: typeof product;
  kind: Kind;
  /** この記録を除く全ファイルの SHA-256。 */
  files: Record<string, string>;
}

/** 展開してできるディレクトリの名前。 */
export function folderName(version: string, kind: Kind): string {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
    throw new Error(`版の形式が正しくありません: ${version}`);
  }
  return `${product}-${version}${kind === 'source' ? '-source' : ''}`;
}

export function archiveName(version: string, kind: Kind): string {
  return `${folderName(version, kind)}.tar.gz`;
}

// .gitignore をすり抜けて追跡されていても、配布物には入れない。
const forbidden = [
  /^docs\/pbi\//,
  /(^|\/)(\.git|\.local|\.kouba|\.sacty-v2|node_modules)\//,
  /(^|\/)\.env(\.|$)/,
  /\.(pem|key|db|sqlite)$/,
  /^examples\/[^/]+\.local\.yaml$/,
];

export function findForbidden(files: readonly string[]): string[] {
  return files.filter((file) => forbidden.some((pattern) => pattern.test(file)));
}

// 起動、デモ、作業イメージの構築、OIDC の配置と、その案内に使うものだけ。開発と試験の材料は入れない。
const ready = [
  /^(README|SECURITY|START)(\.[a-z]+)?\.md$/,
  /^LICENSE(\.\w+)?$/,
  /^(demo\.sh|\.dockerignore)$/,
  // assets は、同梱する docker/review が読む観点の資料。
  /^(api|assets|docs|examples)\//,
  // The review CLI also runs directly in Node under a recipient's package type.
  /^packages\/system\/(package\.json|src\/outbound\.ts)$/,
  /^docker\/(?!test-|Dockerfile\.test$)/,
  /^scripts\/(demo|images|oidc\/render)\.sh$/,
];

export function isReadyFile(file: string): boolean {
  return ready.some((pattern) => pattern.test(file));
}

/**
 * すぐ使える配布物の bin に加える。プログラムは拡張子のない ES モジュールなので、
 * CommonJS を指定した package.json の下に展開されても、種類を取り違えられないようにする。
 */
export const programType: Entry = {
  path: 'bin/package.json',
  data: Buffer.from('{ "type": "module" }\n'),
  executable: false,
};

// 1 つでも欠けると、ビルド、最初のデモ、作業イメージの準備、OIDC の配置のどれかが途中で止まる。
// licenses の原文は画面のビルドが読む。すぐ使える配布物では、全文が THIRD_PARTY_NOTICES.txt に入っている。
const reviewReferences = [
  'assets/review/review-dispatch/references/aggregation.md',
  'assets/review/review-dispatch/references/viewpoints.md',
  'assets/review/review-execution/SKILL.md',
  ...Object.entries({ C: 18, U: 6, X: 3 }).flatMap(([kind, count]) =>
    Array.from(
      { length: count },
      (_, index) => `assets/review/review-execution/references/${kind}-${index + 1}.md`,
    ),
  ),
];
const required: Record<Kind, readonly string[]> = {
  source: [
    ...reviewReferences,
    'LICENSE',
    'LICENSE.Kouba',
    'Makefile',
    'START.md',
    'licenses/core-js-3.38.1.txt',
    'licenses/object-assign.txt',
    'licenses/shadcn-ui.txt',
    'licenses/whatwg-fetch.txt',
    'package-lock.json',
    'package.json',
    'scripts/release/pack.ts',
  ],
  ready: [
    ...reviewReferences,
    'LICENSE',
    'LICENSE.Kouba',
    'START.md',
    'THIRD_PARTY_NOTICES.txt',
    '.dockerignore',
    'apps/web/out/THIRD_PARTY_NOTICES.txt',
    'apps/web/out/index.html',
    programType.path,
    'bin/sacty',
    'bin/sacty-control',
    'bin/sacty-manager',
    'bin/sacty-runtime',
    'bin/sacty-v2',
    'demo.sh',
    'docker/Dockerfile',
    'docker/demo-cli.mjs',
    'docker/images/Dockerfile',
    'docker/images/check.sh',
    'docker/images/describe.sh',
    'docker/images/java/pom.xml',
    'docker/images/sacty-playwright',
    'docker/review/cli.mjs',
    'packages/system/package.json',
    'packages/system/src/outbound.ts',
    'docker/sacty-github',
    'docker/sacty-runtime',
    'examples/sacty-v2.demo.yaml',
    'scripts/demo.sh',
    'scripts/images.sh',
    'scripts/oidc/render.sh',
  ],
};

export function findMissing(files: readonly string[], kind: Kind): string[] {
  return required[kind].filter((file) => !files.includes(file));
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function createManifest(kind: Kind, origin: Origin, entries: readonly Entry[]): Manifest {
  const { version, commit, committed } = origin;
  const files = Object.fromEntries(entries.map((entry) => [entry.path, sha256(entry.data)]));
  return { name: product, kind, version, commit, committed, files };
}

export function parseManifest(text: string): Manifest {
  const value: unknown = JSON.parse(text);
  if (!isManifest(value)) throw new Error(`${manifestName} の形式が正しくありません`);
  return value;
}

function isManifest(value: unknown): value is Manifest {
  return (
    isRecord(value) &&
    value.name === product &&
    kinds.some((kind) => kind === value.kind) &&
    typeof value.version === 'string' &&
    typeof value.commit === 'string' &&
    /^[0-9a-f]{40,64}$/.test(value.commit) &&
    Number.isSafeInteger(value.committed) &&
    isRecord(value.files) &&
    Object.entries(value.files).every(([file, sum]) => isInside(file) && typeof sum === 'string')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 記録を頼りにファイルを読み書きするため、外を指す位置を認めない。 */
function isInside(file: string): boolean {
  return !file.includes('\\') && file.split('/').every((part) => !['', '.', '..'].includes(part));
}

/** 配下の全ファイルを、/ で区切った位置で返す。 */
export async function listFiles(directory: string): Promise<string[]> {
  const found = await readdir(directory, { recursive: true, withFileTypes: true });
  return found
    .filter((item) => !item.isDirectory())
    .map((item) => path.relative(directory, path.join(item.parentPath, item.name)).replaceAll(path.sep, '/'))
    .sort();
}

/** リンクは展開先の外を指せるため、通常のファイルだけを読む。 */
export async function readEntries(directory: string, files: readonly string[]): Promise<Entry[]> {
  const entries: Entry[] = [];
  for (const file of files) {
    const place = path.join(directory, file);
    const info = await lstat(place);
    if (!info.isFile()) throw new Error(`通常のファイルではないため配布できません: ${file}`);
    entries.push({ path: file, data: await readFile(place), executable: (info.mode & 0o100) !== 0 });
  }
  return entries;
}

/** 記録と実物の違いを、利用者が調べられる文で返す。 */
export function compareFiles(files: Readonly<Record<string, string>>, entries: readonly Entry[]): string[] {
  const actual = new Map(entries.map((entry) => [entry.path, sha256(entry.data)]));
  const problems: string[] = [];
  for (const file of Object.keys(files)) {
    if (!actual.has(file)) problems.push(`足りません: ${file}`);
  }
  for (const [file, sum] of actual) {
    if (!Object.hasOwn(files, file)) problems.push(`記録にありません: ${file}`);
    else if (files[file] !== sum) problems.push(`内容が違います: ${file}`);
  }
  return problems;
}
