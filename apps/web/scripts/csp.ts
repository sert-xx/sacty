// 配信側の CSP は、同じオリジンのファイル以外のスクリプトとスタイルを許可しない。
// Next.js が HTML に埋め込む起動用スクリプトを、同じ位置で読み込む外部ファイルへ移す。
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { html as syntax, parse, serializeOuter } from 'parse5';
import { attribute, elements } from './html';

const DIRECTORY = '_next/static/inline';
const EXECUTABLE = /^(?:|module|(?:text|application)\/javascript)$/i;

export interface Externalized {
  html: string;
  /** 書き出し先からの相対パスと、その内容。 */
  files: Map<string, string>;
}

export function externalize(html: string, checkStyles = false): Externalized {
  const files = new Map<string, string>();
  const document = parse(html, { sourceCodeLocationInfo: true });
  const edits: { start: number; end: number; tag: string }[] = [];
  for (const node of elements(document)) {
    if (checkStyles && (node.tagName === 'style' || attribute(node, 'style') !== undefined)) {
      throw new Error(
        '最初の画面の HTML にインラインのスタイルがあります。CSP で無効になるため、クラスで指定してください。',
      );
    }
    if (node.namespaceURI !== syntax.NS.HTML || node.tagName !== 'script') continue;
    const type = attribute(node, 'type')?.trim() ?? '';
    if (attribute(node, 'src') !== undefined || !EXECUTABLE.test(type)) continue;
    const { startTag, endTag } = node.sourceCodeLocation ?? {};
    if (!startTag || !endTag) throw new Error('起動用スクリプトの範囲を確定できません。');
    const body = html.slice(startTag.endOffset, endTag.startOffset);
    const name = `${DIRECTORY}/${createHash('sha256').update(body).digest('hex').slice(0, 20)}.js`;
    files.set(name, body);
    // スクリプト以外は再シリアライズせず、起動順と元の HTML を保つ。
    node.childNodes = [];
    node.attrs.push({ name: 'src', value: '/' + name });
    edits.push({ start: startTag.startOffset, end: endTag.endOffset, tag: serializeOuter(node) });
  }
  const chunks: string[] = [];
  let offset = 0;
  for (const { start, end, tag } of edits.sort((a, b) => a.start - b.start)) {
    chunks.push(html.slice(offset, start), tag);
    offset = end;
  }
  chunks.push(html.slice(offset));
  return { html: chunks.join(''), files };
}

export async function externalizeDirectory(root: string): Promise<void> {
  const names = await readdir(root, { recursive: true });
  if (!names.includes('index.html')) throw new Error('最初の画面の index.html が見つかりません。');
  for (const name of names.filter((name) => name.endsWith('.html'))) {
    const file = path.join(root, name);
    const page = externalize(await readFile(file, 'utf8'), name === 'index.html');
    await mkdir(path.join(root, DIRECTORY), { recursive: true });
    for (const [target, body] of page.files) await writeFile(path.join(root, target), body);
    await writeFile(file, page.html);
  }
}
