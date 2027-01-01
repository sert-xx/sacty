import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Reply } from './reply.js';

/** The replies by decoded path, such as "/app.js". */
export type Pages = ReadonlyMap<string, Reply>;

// Files of any other kind are not part of the console and are never served.
const types: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Reads the exported console once. A request can only select one of these
 * files, so no path in a request ever reaches the file system. The content is
 * served as it is, without any token.
 */
export function loadPages(root: string): Pages {
  const pages = new Map<string, Reply>();
  try {
    // Checked first, so that a wrong directory is not read as a whole.
    if (!lstatSync(path.join(root, 'index.html')).isFile()) throw new Error('not a file');
    for (const file of regularFiles(root)) {
      const extension = path.extname(file);
      if (!Object.hasOwn(types, extension)) continue;
      const target = `/${path.relative(root, file).split(path.sep).join('/')}`;
      const headers = { 'Content-Type': types[extension] };
      pages.set(target, { status: 200, headers, body: readFileSync(file) });
    }
  } catch (error) {
    throw new Error(
      '画面のファイルを読み取れません。SACTY_V2_WEB_ROOT には、書き出した画面の index.html があるディレクトリを指定してください',
      { cause: error },
    );
  }
  return pages;
}

export function findPage(pages: Pages, target: string): Reply | undefined {
  if (target === '/') return pages.get('/index.html');
  try {
    return pages.get(decodeURIComponent(target));
  } catch {
    return undefined;
  }
}

/** Leaves out hidden entries and links. The recursion of Node.js would follow a link to a directory. */
function* regularFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* regularFiles(file);
    else if (entry.isFile()) yield file;
  }
}
