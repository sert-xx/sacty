import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

import { openService, type OpenedService } from '../src/start.js';
import { git, tempDir } from './support.js';

export const url = 'https://github.com/example/stock-context.git';
export const definition = 'version: 1\nname: 在庫管理\ncontext: {format: sacty-v1, path: .}\n';
const connected = 'version: 1\nproviders: {codex: {auth: {mode: subscription}}}\n';

interface Place {
  dir: string;
  /** Commits files to the repository behind the registered URL, or to the one that others share. */
  put(files: Readonly<Record<string, string>>, name?: 'shared-rules'): Promise<string>;
  /** Replaces what the settings file says besides the connection to an AI. */
  configure(text: string): Promise<void>;
  /** Starts the product with these registrations. Without an AI, there is no settings file either. */
  open(registrations?: Readonly<Record<string, string>>, ai?: boolean): Promise<OpenedService>;
}

/** Git itself runs. Only the host of the URL is replaced by a directory of the test. */
export async function place(t: TestContext): Promise<Place> {
  const dir = await tempDir(t);
  const [bin, served] = [join(dir, 'bin'), join(dir, 'served')];
  const locate = (name: string): string => join(served, 'example', `${name}.git`);
  await mkdir(bin);
  for (const repository of ['stock-context', 'shared-rules'].map(locate)) {
    await mkdir(repository, { recursive: true });
    git(repository, 'init', '-q', '--template=', '--initial-branch=main');
    git(repository, 'config', 'uploadpack.allowFilter', 'true');
  }

  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  const script = `#!/bin/sh
if test "$GIT_ALLOW_PROTOCOL" = https; then export GIT_ALLOW_PROTOCOL=file; fi
exec '${real}' -c 'url.file://${served}/.insteadOf=https://github.com/' "$@"
`;
  await writeFile(join(bin, 'git'), script, { mode: 0o755 });
  const { PATH = '' } = process.env;
  process.env.PATH = `${bin}:${PATH}`;
  t.after(() => {
    process.env.PATH = PATH;
  });

  const config = join(dir, 'operation.yaml');
  await writeFile(config, connected);
  const state = join(dir, 'state');
  return {
    dir,
    async put(files, name) {
      const repository = locate(name ?? 'stock-context');
      for (const [file, text] of Object.entries(files)) {
        const path = join(repository, file);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text);
      }
      git(repository, 'add', '--all');
      git(repository, 'commit', '-qm', 'fixture');
      return git(repository, 'rev-parse', 'HEAD');
    },
    configure: (text) => writeFile(config, connected + text),
    open(registrations = { stock: url }, ai = true) {
      const env = { HOME: dir, SACTY_PROJECTS_JSON: JSON.stringify(registrations) };
      const missing = { config: join(dir, 'sacty-v2.yaml'), optionalConfig: true, state } as const;
      return openService(ai ? { config, state } : missing, undefined, env);
    },
  };
}
