import { isBuiltin } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

export const root = path.resolve(import.meta.dirname, '../..');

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
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: unused,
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
  return header + code.replace(/^#!.*\n/, '');
}
