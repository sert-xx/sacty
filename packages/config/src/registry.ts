import { basename, dirname, extname, join } from 'node:path';

import { namePattern } from '@sacty/contracts/config';
import { parseJson } from '@sacty/contracts/json';
import type { ProjectFault, ProjectFaultCode } from '@sacty/contracts/project';
import { isObject } from '@sacty/domain/policy/shape';
import { excluded, openRoot, readRegular } from '@sacty/system/worktree';

import { parseGitUrl } from './git-url.js';
import type { GitUrl } from './git-url.js';
import { entries } from './load/decode.js';
import { resolvePath, sameTarget } from './load/location.js';
import { retiredDrafts } from './load/retired.js';
import type { Settings } from './load/settings.js';
import { parseYaml } from './load/yaml.js';

export interface RegistryOptions {
  env: NodeJS.ProcessEnv;
  /** The names of the projects in the settings file. */
  settingsProjects: readonly string[];
  /** The directory of the journal, or an empty string without one. */
  state: string;
}

export interface Registry {
  /** With `settings`, the projects of the settings file are the only ones. */
  source: 'settings' | 'default' | 'file' | 'environment';
  /** The checked URL of the repository that defines each project. */
  registrations: Record<string, string>;
  /** A name in this list is unusable, even if the settings file also has it. */
  faults: Record<string, ProjectFault>;
  warnings: string[];
  /** Somebody wrote an empty list on purpose. Absent for a file that is missing or blank. */
  cleared?: true;
}

/** The URL is undefined if something other than text was written. */
type Entry = [name: string, url: string | undefined];
type Found = readonly Entry[] | 'cleared';

const maxFile = 512 * 1024;
/** Stands for every invalid name. No request can select it. */
const unnamed = '（不正な名前）';
/** The type requires every setting, so that none is taken for one of another program. */
const settingsNames: ReadonlySet<string> = new Set([
  ...Object.keys({
    version: true,
    database: true,
    defaults: true,
    git_access: true,
    operations: true,
    jira: true,
    confluence: true,
    contexts: true,
    environments: true,
    providers: true,
    backends: true,
  } satisfies Record<Exclude<keyof Settings, 'projects'>, true>),
  retiredDrafts.name,
]);

/**
 * Reads the names and URLs that the operator registered. It opens at most one
 * file and changes nothing. An invalid entry only affects its own name, while a
 * source that cannot be understood as a whole is an error.
 */
export async function readRegistry({ env, settingsProjects, state }: RegistryOptions): Promise<Registry> {
  const { HOME: home = '', SACTY_CONFIG: file = '', SACTY_PROJECTS_JSON: json = '' } = env;
  if (file !== '' && json !== '') {
    throw new Error('SACTY_CONFIG と SACTY_PROJECTS_JSON は同時に指定できません。使う方だけを残してください');
  }
  if (json !== '') {
    const place = 'SACTY_PROJECTS_JSON';
    return register('environment', place, required(place, readJson(json)), settingsProjects);
  }
  if (file !== '') {
    const place = '登録ファイル（SACTY_CONFIG）';
    const found = await readFile(resolvePath('', file), state);
    return register('file', place, required(place, found ?? []), settingsProjects);
  }
  if (settingsProjects.length > 0) return register('settings', '', [], []);
  // A new installation starts without any registration, so this file may be missing.
  const found = home === '' ? [] : await readFile(join(home, '.sacty', 'config.yaml'), state, true);
  return register('default', '登録ファイル（~/.sacty/config.yaml）', found ?? [], []);
}

/** A source that was selected on purpose must not silently provide nothing. */
function required(place: string, found: Found): Found {
  if (found === 'cleared' || found.length > 0) return found;
  throw new Error(
    `${place} に登録がありません。名前と Git の URL を1件以上指定してください。登録をすべて消して履歴だけを使う場合は、projects: {} と書いてください`,
  );
}

function register(source: Registry['source'], place: string, found: Found, taken: readonly string[]): Registry {
  const usable: [string, GitUrl][] = [];
  const faults: [string, ProjectFault][] = [];
  const reject = (name: string, code: ProjectFaultCode, reason: string): void => {
    faults.push([name, { code, message: `${reason}。管理者が ${place} を直し、再起動してください` }]);
  };
  for (const [name, url] of found === 'cleared' ? [] : found) {
    if (!namePattern.test(name)) {
      reject(
        unnamed,
        'invalid',
        '登録の名前が不正です。英数字で始め、英数字と . _ - だけを63文字以内で使ってください',
      );
    } else if (taken.includes(name)) {
      reject(name, 'ambiguous', '同じ名前が運用設定の projects にもあるため、どちらも使えません');
    } else {
      try {
        usable.push([name, readUrl(url)]);
      } catch (error) {
        reject(name, 'invalid', reasonOf(error));
      }
    }
  }
  return {
    source,
    registrations: Object.fromEntries(usable.map(([name, { url }]) => [name, url])),
    faults: Object.fromEntries(faults),
    warnings: aliases(usable),
    ...(found === 'cleared' && { cleared: true }),
  };
}

function readUrl(url: string | undefined): GitUrl {
  if (url === undefined) {
    throw new Error(
      'Git の URL を文字列で指定してください。path や checks を書くプロジェクトは -config の運用設定に置きます',
    );
  }
  return parseGitUrl(url);
}

/** Two names for one repository are allowed, but can also be a copied line. */
function aliases(usable: readonly [string, GitUrl][]): string[] {
  const groups = Map.groupBy(usable, ([, { key }]) => key);
  return [...groups.values()].flatMap((group) => {
    if (group.length === 1) return [];
    const names = group.map(([name]) => name).join('、');
    return [`${names} は同じ Git を指しています。意図した別名か確認してください`];
  });
}

function readJson(text: string): Found {
  let value: unknown;
  try {
    value = parseJson(text);
  } catch (error) {
    throw new Error(`SACTY_PROJECTS_JSON: ${reasonOf(error)}`, { cause: error });
  }
  if (!isObject(value)) {
    throw new Error('SACTY_PROJECTS_JSON は {"名前": "Git の URL"} の形で指定してください');
  }
  const found = Object.entries(value);
  if (found.length === 0) return 'cleared';
  return found.map(([name, url]): Entry => [name, typeof url === 'string' ? url : undefined]);
}

/** Undefined only for an optional file that does not exist. */
async function readFile(file: string, state: string, optional = false): Promise<Found | undefined> {
  if (excluded(file) || !['.yaml', '.yml'].includes(extname(file))) {
    throw new Error('登録ファイルには専用の YAML ファイルを指定してください');
  }
  const folder = dirname(file);
  if (state !== '' && sameTarget({ path: folder }, { path: state })) {
    throw new Error(
      `登録ファイルのフォルダー ${folder} は状態の保存先に使えません。-state に別の専用フォルダーを指定してください`,
    );
  }
  let data: Uint8Array;
  try {
    const root = await openRoot(folder);
    try {
      ({ data } = await readRegular(root, basename(file), maxFile));
    } finally {
      await root.close();
    }
  } catch (error) {
    if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new Error(
      `登録ファイル ${file} を読み取れません。場所と権限、リンクではない512 KiB以内のファイルであることを確認してください`,
      { cause: error },
    );
  }
  try {
    return readYaml(decodeUtf8(data));
  } catch (error) {
    throw new Error(`登録ファイル ${file}: ${reasonOf(error)}`, { cause: error });
  }
}

function decodeUtf8(data: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('UTF-8 で保存してください');
  }
}

function readYaml(text: string): Found {
  // A file with only comments registers nothing. The parser would reject it.
  if (text.split('\n').every((line) => /^\s*(?:#|$)/.test(line))) return [];
  const root = new Map(entries(parseYaml(text), ''));
  const others = [...root.keys()].filter((name) => name !== 'projects');
  const other = others.find((name) => !settingsNames.has(name)) ?? others[0];
  if (other !== undefined) throw misplaced(other);
  const projects = root.get('projects');
  if (projects === undefined) return [];
  // A name without anything after it can be a line that somebody has not finished.
  if (projects.kind === 'map' && projects.fields.size === 0) return 'cleared';
  return entries(projects, 'projects').map(([name, node]): Entry => [
    name,
    node.kind === 'scalar' && typeof node.value === 'string' ? node.value : undefined,
  ]);
}

/**
 * The file can belong to another program, so the advice is not to edit it. Only
 * the retired setting is known to be from here, and moving it would not help.
 */
function misplaced(name: string): Error {
  if (name === retiredDrafts.name) return new Error(retiredDrafts.message);
  const shown = namePattern.test(name) ? name : '不明な項目';
  const [reason, advice] = settingsNames.has(name)
    ? ['運用設定の項目なので、', '運用設定は -config で指定し']
    : ['', '旧版の設定ファイルなら変更せずに残し'];
  return new Error(
    `${shown} は${reason}登録ファイルに書けません。${advice}、projects だけを書いた別のファイルを SACTY_CONFIG で指定してください`,
  );
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : '登録が不正です';
}
