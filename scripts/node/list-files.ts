import { readdir } from 'node:fs/promises';
import path from 'node:path';

// Node.js 26 の再帰列挙では、リンクの先を調べてしまう。実ディレクトリだけを降りる。
export async function listFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  async function visit(relative: string): Promise<void> {
    for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.push(name);
      else throw new Error(`通常のファイルではないため配布できません: ${name}`);
    }
  }
  await visit('');
  return files.sort();
}
