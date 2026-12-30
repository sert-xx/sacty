import type { Dirent } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';

import { namePattern } from '@sacty/contracts/config';
import { openRoot } from '@sacty/system/worktree/filesystem';
import type { Directory } from '@sacty/system/worktree/filesystem';
import { excluded, safePath } from '@sacty/system/worktree/paths';

import { maxManifest } from './files.js';
import { readDirectoryManifest } from './manifest.js';
import { checkSize, lockSkills, removeSkills, setSkill } from './material.js';
import type { Draft } from './material.js';
import { decodeText, maxText, normalizeText } from './normalize.js';

const maxRuleFiles = 64;
const maxVisited = 1024;
const maxDepth = 8;

/** Applies a directory of the operator. Only its fixed names are opened, and never a link. */
export async function applyDirectory(draft: Draft, path: string, source: string): Promise<void> {
  const root = await openLayer(path, source);
  try {
    const entries = new Map((await root.list()).map((entry) => [entry.name, entry]));
    const manifest = entries.has('context.yaml')
      ? await readText(root, 'context.yaml', `${source}/context.yaml`, maxManifest)
      : undefined;
    const { locked, remove } = readDirectoryManifest(manifest);
    removeSkills(draft.skills, remove);

    const rules = entries.get('rules');
    if (entries.has('rules.md')) {
      const name = `${source}/rules.md`;
      draft.rules.push({ source: name, text: await readText(root, 'rules.md', name) });
    } else if (rules !== undefined) {
      await enter(root, rules, source, (child) => addRules(draft, child, `${source}/rules`));
    }

    const skills = entries.get('skills');
    if (skills !== undefined) {
      await enter(root, skills, source, (child) => addSkills(draft, child, source));
    }
    lockSkills(draft.skills, locked);
    checkSize(draft);
  } finally {
    await root.close();
  }
}

async function openLayer(path: string, source: string): Promise<Directory> {
  try {
    const info = await lstat(path);
    if (info.isDirectory() && !excluded(path) && !excluded(await realpath(path))) {
      return await openRoot(path);
    }
  } catch {
    // Reported below, without the path on the host.
  }
  throw new Error(`規約の層 ${source} を開けません。リンクではないディレクトリを指定してください`);
}

async function enter(
  parent: Directory,
  entry: Dirent,
  source: string,
  use: (child: Directory) => Promise<void>,
): Promise<void> {
  if (!entry.isDirectory()) {
    throw new Error(`${source}/${entry.name} は通常のディレクトリにしてください`);
  }
  const child = await parent.directory(entry.name);
  try {
    await use(child);
  } finally {
    await child.close();
  }
}

async function readText(directory: Directory, part: string, name: string, limit = maxText): Promise<string> {
  let data: Uint8Array;
  try {
    ({ data } = await directory.readFile(part, limit));
  } catch {
    throw new Error(`${name} は、リンクではない ${limit / 1024} KiB 以内のファイルにしてください`);
  }
  const text = normalizeText(decodeText(data) ?? '', limit);
  if (text === undefined) throw new Error(`${name} は空でない UTF-8 テキストにしてください`);
  return text;
}

async function sorted(directory: Directory): Promise<Dirent[]> {
  return (await directory.list()).sort((a, b) => (a.name < b.name ? -1 : 1));
}

async function addRules(draft: Draft, directory: Directory, source: string): Promise<void> {
  const entries = await sorted(directory);
  if (entries.length > maxRuleFiles) throw new Error('規約ファイルが多すぎます');
  for (const entry of entries) {
    const name = `${source}/${entry.name}`;
    if (!safePath(entry.name) || entry.isSymbolicLink()) {
      throw new Error(`${source} にリンクや機密ファイルは使用できません`);
    }
    if (!entry.name.endsWith('.md')) continue;
    draft.rules.push({ source: name, text: await readText(directory, entry.name, name) });
  }
}

async function addSkills(draft: Draft, root: Directory, source: string): Promise<void> {
  const found = new Set<string>();
  let visited = 0;

  async function visit(directory: Directory, parents: readonly string[]): Promise<void> {
    for (const entry of await sorted(directory)) {
      visited++;
      if (visited > maxVisited || parents.length > maxDepth) {
        throw new Error('スキルのファイル数または階層が上限を超えました');
      }
      const path = [...parents, entry.name].join('/');
      if (!safePath(path) || entry.isSymbolicLink()) {
        throw new Error('スキルにリンクや機密ファイルは使用できません');
      }
      if (entry.isDirectory()) {
        await enter(directory, entry, source, (child) => visit(child, [...parents, entry.name]));
      } else if (entry.name === 'SKILL.md') {
        // The first parent is the skills directory itself, which has no name to use.
        const name = parents.slice(1).at(-1) ?? '';
        if (!namePattern.test(name) || found.has(name)) {
          throw new Error('名前が不正または重複したスキルがあります');
        }
        found.add(name);
        const file = `${source}/${path}`;
        setSkill(draft.skills, name, file, await readText(directory, entry.name, file));
      }
    }
  }

  await visit(root, ['skills']);
}
