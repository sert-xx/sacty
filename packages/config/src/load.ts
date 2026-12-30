import { lstat } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';

import type { Config } from '@sacty/contracts/config';
import { excluded, openRoot, readRegular } from '@sacty/system/worktree';

import { resolveSettings } from './load/resolve.js';
import { rejectRetired } from './load/retired.js';
import { settings } from './load/settings.js';
import { parseYaml } from './load/yaml.js';

export { sidecar, validateBackend } from './load/backend.js';
export type { BackendFields } from './load/backend.js';
export { layerBranch, mergeReferences, profile } from './load/context.js';
export type { Profile } from './load/context.js';
export { validateEnvironment } from './load/environment.js';
export { sameTarget } from './load/location.js';
export { destination, pageId, validatePageTarget } from './load/page.js';
export { validateProject } from './load/project.js';
export { validateDatabase } from './load/resolve.js';

const maxSettings = 512 * 1024;

/** Reads the settings of an operator. Never use it for a file from a repository. */
export async function loadConfig(path: string): Promise<Config> {
  const file = resolve(path);
  if (excluded(file) || !['.yaml', '.yml'].includes(extname(file))) {
    throw new Error('設定には専用の YAML ファイルを指定してください');
  }
  return parseConfig(await readSettings(file), dirname(file));
}

/** Like `loadConfig`, but for a place that nobody has selected. Undefined if nothing is there. */
export async function findConfig(path: string): Promise<Config | undefined> {
  try {
    await lstat(path);
  } catch (error) {
    // Any other failure is explained by the attempt to read the file.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
  }
  return loadConfig(path);
}

/** The settings in place of a file. They hold no project and no connection to an AI. */
export function standardConfig(): Config {
  return resolveSettings({ version: 1 }, '');
}

/** Relative paths in the text start at the base directory. */
export function parseConfig(text: string, baseDir: string): Config {
  const root = parseYaml(text);
  rejectRetired(root);
  return resolveSettings(settings(root, ''), baseDir);
}

async function readSettings(file: string): Promise<string> {
  let data: Uint8Array;
  try {
    const root = await openRoot(dirname(file));
    try {
      ({ data } = await readRegular(root, basename(file), maxSettings));
    } finally {
      await root.close();
    }
  } catch (error) {
    throw new Error(
      `設定ファイル ${file} を読み取れません。場所と権限、リンクではない512 KiB以内のファイルであることを確認してください`,
      { cause: error },
    );
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('設定ファイルは UTF-8 で保存してください');
  }
}
