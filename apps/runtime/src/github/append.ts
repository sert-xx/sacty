import { PublicationError } from '@sacty/contracts/backend';
import { inSources } from '@sacty/domain/worktree';
import type { FileChanges } from '@sacty/system/github-append';
import type { Repository } from './repository.js';

/** The GitHub mutation can describe regular file contents, not mode changes or links. */
export async function stagedFiles(repository: Repository, base: string): Promise<FileChanges> {
  const result: FileChanges = { additions: [], deletions: [] };
  const pairs = (
    await repository.git(['diff-index', '--cached', '--no-renames', '--raw', '-z', base, '--'])
  ).split('\0');
  for (let n = 0; n < pairs.length - 1; n += 2) {
    const path = pairs[n + 1];
    const modes = /^:(100644|000000) (100644|000000) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(pairs[n]);
    if (!modes || !inSources(path)) throw new PublicationError('unwritten');
    if (modes[3] === 'D') {
      result.deletions.push({ path });
      continue;
    }
    const { stdout, code } = await repository.attempt('git', ['cat-file', 'blob', ':' + path]);
    if (code !== 0) throw new PublicationError('unwritten');
    result.additions.push({ path, contents: stdout.toString('base64') });
  }
  return result;
}
