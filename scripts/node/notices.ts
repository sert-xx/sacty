import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { listFiles } from './list-files.js';
import { createRequire } from 'node:module';
import path from 'node:path';
import { productLicenses, programs } from './bundle.js';
import {
  fromComment,
  mergeNotice,
  packageNotices,
  parseNotices,
  productNotices,
  readIfPresent,
  renderNotices,
  savedNotices,
  type Original,
} from './licenses.js';

export const noticesFile = 'THIRD_PARTY_NOTICES.txt';

const web = 'apps/web/out';
// apps/web/src/components/ui の元になった部品。npm の依存ではないため、原文をリポジトリに置く。
const webLicenses = [...productLicenses, 'licenses/shadcn-ui.txt'];
// next は起動用のスクリプト、tailwindcss は CSS を生成する。どちらもソースマップだけでは分からない。
const generators = ['next', 'tailwindcss'];

const generated = /^_next\/static\/(?:inline\/[^/]+|[^/]+\/_\w+Manifest)\.js$/;
// ファイルの末尾にある参照。マップの名前は元のファイルと違うが、同じディレクトリにある。ほかの場所は認めない。
const mapLink = /\n*(?:\/\/|\/\*)# sourceMappingURL=([^/*\s]+\.map)(?:\*\/)?\s*$/;

/** 中の依存と版を確かめた polyfill。sha256 は、導入済みのファイルをそのまま計算した値。 */
export interface Polyfill {
  sha256: string;
  licenses: readonly Original[];
}

// ES モジュールに対応しないブラウザー用に、Next.js が複数の依存を 1 つにまとめたファイル。
const polyfillFile = 'node_modules/next/dist/build/polyfills/polyfill-nomodule.js';
// 圧縮されていて、中身から依存と版を漏れなく知ることはできない。確かめた時と同じ内容かどうかだけを判定する。
// 根拠は、next 16.4.5 のタグにある次のファイルの dependencies。
// https://github.com/vercel/next.js/blob/v16.4.5/packages/next-polyfill-nomodule/package.json
// 内容が変わったら、導入した版のタグで同じファイルを見る。依存、版、原文を直してから、sha256 を更新する。
const confirmedPolyfill: Polyfill = {
  sha256: '0973c1d64c88adc8e3c950410cb58b288f72118d5965b78049438deb8f2f9683',
  licenses: [
    { title: 'core-js 3.38.1', file: 'licenses/core-js-3.38.1.txt' },
    { title: 'object-assign 4.1.1', file: 'licenses/object-assign.txt' },
    { title: 'whatwg-fetch 3.0.0', file: 'licenses/whatwg-fetch.txt' },
  ],
};

interface SourceMap {
  sources?: (string | null)[];
  sections?: { map?: SourceMap; url?: string }[];
  mappings?: string;
}

// Next.js 16.5 の分割マップでは参照元は各区画にあり、区切りだけのマップも挟まる。
function mapSources(map: SourceMap): (string | null)[] {
  const sources = [...(map.sources ?? [])];
  for (const section of map.sections ?? []) {
    if (!section.map || section.url !== undefined) {
      sources.push(null);
      continue;
    }
    const nested = mapSources(section.map);
    if (nested.length === 0 && section.map.mappings !== 'A') sources.push(null);
    sources.push(...nested);
  }
  return sources;
}

/**
 * 書き出した画面に、含まれる依存の利用条件を付ける。ソースマップは依存を調べるためだけに使い、配布しない。
 * 由来の分からないファイルがあれば、何も変えずに失敗する。polyfill は、試験でだけ別の内容に替える。
 */
export async function writeWebNotices(root: string, polyfill = confirmedPolyfill): Promise<void> {
  const out = path.join(root, web);
  const names = await listFiles(out);
  const maps = names.filter((name) => name.endsWith('.map'));
  if (maps.length === 0) throw new Error('画面のソースマップがありません。ビルドし直してください');
  const legacy = await readPolyfill(root, polyfill.sha256);

  const unknown: string[] = [];
  const origins = new Set<string>();
  for (const name of maps) {
    const sources = mapSources(JSON.parse(await readFile(path.join(out, name), 'utf8')) as SourceMap);
    if (sources.length === 0) unknown.push(name);
    for (const source of sources) origins.add(source ?? `${name} の名前のない参照元`);
  }

  const files: string[] = [];
  for (const source of origins) {
    // Turbopack の実行部分は next に含まれる。その利用条件は generators で付ける。
    if (source.startsWith('turbopack:///[turbopack]/')) continue;
    const file = sourceFile(source);
    if (file === undefined) unknown.push(source);
    else files.push(path.join(root, file));
  }

  const unlinked = new Map<string, string>();
  for (const name of names) {
    if (!name.startsWith('_next/') || maps.includes(name) || generated.test(name)) continue;
    const code = await readFile(path.join(out, name), 'utf8');
    const link = mapLink.exec(code);
    // 参照がなくてもよいのは、確かめた polyfill をそのまま書き出したファイルだけ。末尾の改行の違いは認める。
    const known = link ? maps.includes(`${path.posix.dirname(name)}/${link[1]}`) : code.trimEnd() === legacy;
    if (!known) unknown.push(name);
    if (link) unlinked.set(name, `${code.slice(0, link.index)}\n`);
  }
  if (unknown.length > 0) {
    throw new Error(`画面に、由来を確かめられないファイルがあります:\n${unknown.join('\n')}`);
  }

  const { resolve } = createRequire(path.join(root, 'apps/web/package.json'));
  files.push(...generators.map((name) => resolve(`${name}/package.json`)));
  const notices = [
    ...(await productNotices(root, webLicenses)),
    ...(await savedNotices(root, polyfill.licenses)),
    ...(await packageNotices(files, path.join(root, 'licenses'))),
  ];

  for (const [name, code] of unlinked) await writeFile(path.join(out, name), code);
  for (const name of maps) await rm(path.join(out, name));
  await writeFile(path.join(out, noticesFile), renderNotices(notices));
}

/** base にある 4 つのプログラムと画面から表示を取り出し、1 つの一覧にする。1 つでも欠けていれば失敗する。 */
export async function collectNotices(base: string): Promise<string> {
  const found = new Map<string, string>();
  const add = async (file: string, extract: (text: string) => string): Promise<void> => {
    const notices = parseNotices(extract((await readIfPresent(path.join(base, file))) ?? ''));
    if (notices.length === 0) throw new Error(`${file} に利用条件の表示がありません。ビルドし直してください`);
    for (const notice of notices) mergeNotice(found, notice);
  };
  for (const name of Object.values(programs)) await add(`bin/${name}`, fromComment);
  await add(`${web}/${noticesFile}`, (text) => text);

  const introduction = [
    'Licenses and third-party notices for Sacty',
    '',
    `This file covers the programs in bin/ and the console in ${web}/.`,
    'It does not cover container images or tools that you obtain separately.',
    '',
    '',
  ].join('\n');
  return introduction + renderNotices([...found].map(([title, text]) => ({ title, text })));
}

/** ソースマップの参照元の、リポジトリのルートからの位置。製品と導入済みの依存でなければ undefined。 */
function sourceFile(source: string): string | undefined {
  const file = /^turbopack:\/\/\/\[project\]\/((?:apps|packages|node_modules)\/.+)$/.exec(source)?.[1];
  if (file === undefined || file.split('/').includes('..')) return undefined;
  // lucide-react のソースマップは、開発元の共有部品を、導入されない別のパッケージとして示す。
  return file.replace(/^node_modules\/shared\//, 'node_modules/lucide-react/');
}

/** 導入済みの polyfill の内容。末尾の改行は除く。確かめた時と違えば、依存が変わった可能性があるため失敗する。 */
async function readPolyfill(root: string, confirmed: string): Promise<string> {
  const data = await readFile(path.join(root, polyfillFile));
  const actual = createHash('sha256').update(data).digest('hex');
  if (actual !== confirmed) {
    throw new Error(
      `Next.js の polyfill が、依存を確かめた時と違います。scripts/node/notices.ts の confirmedPolyfill にある説明に沿って、依存を確かめ直してください: ${actual}`,
    );
  }
  return data.toString('utf8').trimEnd();
}
