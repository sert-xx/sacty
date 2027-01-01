import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bundleProgram, programs, root } from './bundle.js';

function isApp(value: string): value is keyof typeof programs {
  return Object.hasOwn(programs, value);
}

const app = process.argv[2] ?? '';
if (!isApp(app)) throw new Error(`app を指定してください: ${Object.keys(programs).join(', ')}`);

const code = await bundleProgram(path.join(root, 'apps', app, 'src/main.ts'));
await install(programs[app], code);
// The short name and the versioned name always load the very same CLI.
if (app === 'cli') await install('sacty', "#!/usr/bin/env node\nimport './sacty-v2';\n");

async function install(name: string, code: string): Promise<void> {
  const target = path.join(root, 'bin', name);
  // 使用中の起動ファイルを、途中まで書き換えた状態にしない。
  const temporary = `${target}.${process.pid}.tmp`;
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(temporary, code, { mode: 0o755 });
  await rename(temporary, target);
  console.log(path.relative(root, target));
}
