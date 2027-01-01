#!/usr/bin/env node
// Run operator-approved tools in a disposable sibling. Never hide a project's
// source under a dependency mount. Keep workspace links bound to this revision.
// docker/Dockerfile.npm installs the dependencies that this command links.
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const installed = '/opt/sacty-npm';
// Reserved for a source whose package files differ from the installed ones. The
// controller stops on it instead of asking for a repair. Keep the value equal
// to mismatch in packages/domain/src/project/dependencies.ts.
const MISMATCH = 78;

function definition(root, file) {
  try {
    return readFileSync(join(root, file));
  } catch {
    return null;
  }
}

const lock = definition(installed, 'package-lock.json');
const links = Object.fromEntries(
  Object.entries(lock ? JSON.parse(lock).packages : {})
    .filter(([, v]) => v.link)
    .map(([k, v]) => [k, v.resolved]),
);
const definitions = [
  'package.json',
  'package-lock.json',
  ...Object.values(links).map((p) => join(p, 'package.json')),
];
const prepared = definitions.every((file) => {
  const expected = definition(installed, file);
  return expected && definition(process.cwd(), file)?.equals(expected);
});
if (!prepared) {
  console.error('依存定義がイメージの構築時と一致しません。作業イメージを作り直してください。');
  process.exit(MISMATCH);
}

const work = mkdtempSync(join(tmpdir(), 'sacty-npm-'));
function linkModules(prefix, links) {
  const source = join(installed, prefix);
  if (!existsSync(source)) return;
  mkdirSync(join(work, prefix), { recursive: true });
  for (const name of readdirSync(source)) {
    const key = join(prefix, name);
    if (name.startsWith('@')) {
      linkModules(key, links);
      continue;
    }
    const target = links[key];
    symlinkSync(target ? join(work, target) : join(installed, key), join(work, key));
  }
}

try {
  cpSync(process.cwd(), work, { recursive: true });
  linkModules('node_modules', links);
  for (const dir of new Set(Object.values(links))) {
    linkModules(join(dir, 'node_modules'), links);
  }
  let args = process.argv.slice(2);
  const env = {
    ...process.env,
    PATH: join(work, 'node_modules/.bin') + ':' + process.env.PATH,
    npm_config_offline: 'true',
    npm_config_ignore_scripts: 'true',
  };
  do {
    const cut = args.indexOf('--then');
    const cmd = cut < 0 ? args : args.slice(0, cut);
    if (!cmd[0]) throw new Error('検証コマンドを指定してください');
    const proc = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', cwd: work, env });
    if (proc.error) {
      console.error('検証ツールを起動できません', cmd[0]);
      process.exitCode = 127;
      break;
    }
    if (proc.status !== 0) {
      // A tool must not be able to report the reserved status.
      process.exitCode = proc.status === MISMATCH ? 1 : proc.status || 1;
      break;
    }
    args = cut < 0 ? [] : args.slice(cut + 1);
  } while (args.length);
} finally {
  rmSync(work, { recursive: true, force: true });
}
