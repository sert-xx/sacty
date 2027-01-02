import { isBuiltin } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { readReferences } from '../../apps/runtime/src/prompt/viewpoints.js';
import { packageNotices, productNotices, renderNotices, toComment } from './licenses.js';

export const root = path.resolve(import.meta.dirname, '../..');

/** 製品自身の利用条件。どの配布物にも付ける。 */
export const productLicenses = ['LICENSE', 'LICENSE.Kouba'];

/** apps のディレクトリ名と、bin に置く起動名。 */
export const programs = {
  cli: 'sacty-v2',
  control: 'sacty-control',
  manager: 'sacty-manager',
  runtime: 'sacty-runtime',
} as const;

// pg が任意で使うネイティブ実装。使わないので配布物にも含めない。
const unused = ['pg-native'];

// CommonJS の依存は、束ねた後も組み込みモジュールを require で読む。
const header = `#!/usr/bin/env node
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
`;

/** 入口とその依存を、Node だけで動く 1 つの ES モジュールにまとめる。 */
export async function bundle(entry: string): Promise<string> {
  return (await compile(entry)).code;
}

/** 配布するプログラムを作る。1 ファイルだけをコピーしても、含まれる依存の利用条件が欠けない。 */
export async function bundleProgram(entry: string): Promise<string> {
  const { code, files } = await compile(entry);
  const notices = [
    ...(await productNotices(root, productLicenses)),
    ...(await packageNotices(files, path.join(root, 'licenses'))),
  ];
  return `${code}\n${toComment(renderNotices(notices))}`;
}

/** files は、code に実際に入ったファイル。 */
async function compile(entry: string): Promise<{ code: string; files: string[] }> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    external: unused,
    // 観点の資料は 1 ファイルの中に持たせる。この名前を使わないプログラムには入らない。
    define: { SACTY_VIEWPOINTS: JSON.stringify(JSON.stringify(readReferences())) },
    legalComments: 'eof',
    logLevel: 'warning',
  });
  const missing = Object.values(result.metafile.outputs)
    .flatMap((output) => output.imports)
    .filter((item) => item.external && !isBuiltin(item.path) && !unused.includes(item.path))
    .map((item) => item.path);
  if (missing.length > 0) {
    throw new Error(`配布物に含められない依存があります: ${[...new Set(missing)].join(', ')}`);
  }
  const code = result.outputFiles.map((file) => file.text).join('');
  const files = Object.values(result.metafile.outputs)
    .flatMap((output) => Object.entries(output.inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
    .map(([file]) => path.resolve(file));
  return { code: header + code.replace(/^#!.*\n/, ''), files };
}
