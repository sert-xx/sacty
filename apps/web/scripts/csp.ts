// 配信側の CSP は、同じオリジンのファイル以外のスクリプトとスタイルを許可しない。
// Next.js が HTML に埋め込む起動用スクリプトを、同じ位置で読み込む外部ファイルへ移す。
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DIRECTORY = '_next/static/inline';
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const EXECUTABLE = /^(?:|module|(?:text|application)\/javascript)$/i;
const INLINE_STYLE = /<style[\s>]|<[^>]+\sstyle=/i;

export interface Externalized {
  html: string;
  /** 書き出し先からの相対パスと、その内容。 */
  files: Map<string, string>;
}

export function externalize(html: string): Externalized {
  const files = new Map<string, string>();
  const replaced = html.replace(SCRIPT, (tag: string, attributes: string, body: string) => {
    const type = /\stype="([^"]*)"/i.exec(attributes)?.[1] ?? '';
    if (/\ssrc=/i.test(attributes) || !EXECUTABLE.test(type)) return tag;
    const name = `${DIRECTORY}/${createHash('sha256').update(body).digest('hex').slice(0, 20)}.js`;
    files.set(name, body);
    // async や defer を付けない。元と同じ順序で、DOMContentLoaded より前に実行する。
    return `<script${attributes} src="/${name}"></script>`;
  });
  return { html: replaced, files };
}

export async function externalizeDirectory(root: string): Promise<void> {
  const names = await readdir(root, { recursive: true });
  for (const name of names.filter((name) => name.endsWith('.html'))) {
    const file = path.join(root, name);
    const page = externalize(await readFile(file, 'utf8'));
    await mkdir(path.join(root, DIRECTORY), { recursive: true });
    for (const [target, body] of page.files) await writeFile(path.join(root, target), body);
    await writeFile(file, page.html);
  }
  if (INLINE_STYLE.test(await readFile(path.join(root, 'index.html'), 'utf8'))) {
    throw new Error(
      '最初の画面の HTML にインラインのスタイルがあります。CSP で無効になるため、クラスで指定してください。',
    );
  }
}
