import { createHash } from 'node:crypto';

import type { Delta, File } from '@sacty/contracts/worktree';
import { deltaPaths, fileData } from '@sacty/system/worktree';

import { GitHubError } from './error.js';
import type { Gh } from './gh.js';
import { readSha, readTree } from './repository.js';

/** One name in a directory. Links and submodules count as files with their own mode. */
interface Node {
  directory?: string;
  /** The mode and the object. */
  file?: string;
}

/**
 * Whether two trees differ in exactly the files of a change, including their
 * modes. It only reads. Git gives equal directories the same name, so only the
 * ones that differ are listed.
 */
export async function differsBy(
  gh: Gh,
  repo: string,
  trees: { before: string; after: string },
  delta: Delta,
  signal?: AbortSignal,
): Promise<boolean> {
  const missing = new Map<string, string | null>();
  for (const path of deltaPaths(delta)) missing.set(path, storedFile(delta[path] ?? null));

  const compare = async (
    before: string | undefined,
    after: string | undefined,
    parent: string,
  ): Promise<boolean> => {
    if (before === after) return true;
    const [old, now] = await Promise.all([
      readDirectory(gh, repo, before, signal),
      readDirectory(gh, repo, after, signal),
    ]);
    for (const name of new Set([...old.keys(), ...now.keys()])) {
      const path = `${parent}${name}`;
      const left = old.get(name);
      const right = now.get(name);
      if (left?.file !== right?.file) {
        // Not a part of the change, or another content.
        if (missing.get(path) !== (right?.file ?? null)) return false;
        missing.delete(path);
      }
      if (!(await compare(left?.directory, right?.directory, `${path}/`))) return false;
    }
    return true;
  };
  return (await compare(trees.before, trees.after, '')) && missing.size === 0;
}

/** The mode and the object under which Git stores a file. Null stands for a deletion. */
function storedFile(file: File | null): string | null {
  if (file === null) return null;
  const data = fileData(file);
  const object = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
  return `${file.executable ? '100755' : '100644'} ${object}`;
}

async function readDirectory(
  gh: Gh,
  repo: string,
  tree: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Map<string, Node>> {
  const nodes = new Map<string, Node>();
  if (tree === undefined) return nodes;
  const { items, truncated } = await readTree(gh, repo, tree, false, signal);
  if (truncated) throw new GitHubError('truncated');
  for (const { path, type, mode, sha } of items) {
    if (typeof path !== 'string' || typeof mode !== 'string') throw new GitHubError('unavailable');
    const object = readSha(sha);
    nodes.set(path, type === 'tree' ? { directory: object } : { file: `${mode} ${object}` });
  }
  return nodes;
}
