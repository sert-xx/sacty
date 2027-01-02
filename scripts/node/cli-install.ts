import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import release from '../../package.json' with { type: 'json' };

// Keep the v1 marker so a managed installation can be updated in place.
const header = '#!/bin/sh\n# sacty-launcher: npm run cli:install が作った sacty の起動の入口\n';

function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function launcher(entry: string) {
  return [
    header + 'node=' + quote(process.execPath),
    'entry=' + quote(entry),
    'if [ ! -x "$node" ] || [ ! -f "$entry" ]; then',
    '  echo "Sacty または Node.js が見つかりません。ソースのルートで npm run cli:install を再実行してください。" >&2',
    '  exit 1',
    'fi',
    'exec "$node" "$entry" "$@"',
    '',
  ].join('\n');
}

function canonical(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// npm run prepends transient search paths which are absent in the user's shell.
export function shellPath(repo: string, path: string, npm: boolean) {
  const dirs = path.split(delimiter);
  if (npm) {
    const injected = new Set<string>();
    for (let dir = resolve(repo); ; dir = dirname(dir)) {
      injected.add(canonical(join(dir, 'node_modules', '.bin')));
      if (dirname(dir) === dir) break;
    }
    while (
      dirs.length &&
      (!dirs[0] || injected.has(canonical(dirs[0])) || basename(dirs[0]) === 'node-gyp-bin')
    )
      dirs.shift();
  }
  return dirs.filter(Boolean);
}

export function pathWarning(target: string, dirs: string[]) {
  const destination = dirname(target);
  const visible = dirs.some((dir) => canonical(dir) === canonical(destination));
  for (const dir of dirs) {
    const file = join(dir, 'sacty');
    try {
      accessSync(file, constants.X_OK);
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    if (canonical(file) === canonical(target)) return;
    const reason = visible ? '' : destination + ' は PATH にありません。';
    return (
      reason +
      '現在の sacty は ' +
      file +
      ' です。切り替える場合は PATH の先頭に ' +
      destination +
      ' を指定してください。併用する場合はフルパスで実行してください。'
    );
  }
  return 'PATH に ' + destination + ' を追加してください。';
}

function managed(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isFile() && info.size < 64 * 1024 && readFileSync(file, 'utf8').startsWith(header)) return info;
  throw new Error(file + ' は管理対象外です。上書きしません。SACTY_BIN_DIR で別の場所を指定してください。');
}

export function install(repo: string, dir: string) {
  const target = join(dir, 'sacty');
  const entry = join(repo, 'bin', 'sacty-v2');
  mkdirSync(dir, { recursive: true });
  const before = managed(target);
  // Test the staged script before switching an existing command to the new build.
  const staged = join(dir, '.sacty-' + randomUUID());
  writeFileSync(staged, launcher(entry), { flag: 'wx', mode: 0o755 });
  try {
    chmodSync(staged, 0o755);
    const version = execFileSync(staged, ['--version'], { encoding: 'utf8', timeout: 15000 }).trim();
    if (version !== 'sacty-v2 ' + release.version) throw new Error('ビルドした CLI の版が一致しません。');
    if (before) {
      const current = managed(target);
      if (
        !current ||
        before.dev !== current.dev ||
        before.ino !== current.ino ||
        before.ctimeMs !== current.ctimeMs
      ) {
        throw new Error('インストール中に ' + target + ' が変わりました。再確認してください。');
      }
      renameSync(staged, target);
    } else {
      // Fail without overwriting a file created while the version check ran.
      linkSync(staged, target);
    }
    return target;
  } finally {
    if (lstatSync(staged, { throwIfNoEntry: false })) unlinkSync(staged);
  }
}

if (import.meta.main) {
  try {
    if (process.platform === 'win32') throw new Error('macOS または Linux で実行してください。');
    const repo = resolve(import.meta.dirname, '../..');
    const dir = resolve(process.env.SACTY_BIN_DIR?.trim() || join(homedir(), '.local', 'bin'));
    const target = install(repo, dir);
    console.log('Sacty ' + release.version + ' を ' + target + ' にインストールしました。');
    const warning = pathWarning(
      target,
      shellPath(repo, process.env.PATH ?? '', Boolean(process.env.npm_lifecycle_event)),
    );
    if (warning) console.warn(warning);
    const command = warning ? quote(target) : 'sacty';
    console.log(command + ' --version で確認できます。起動中の sacty up は停止して起動し直してください。');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'sacty をインストールできませんでした。');
    process.exitCode = 1;
  }
}
