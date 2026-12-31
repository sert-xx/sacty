import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/** 製品または依存 1 つ分の表示。text は、改行と行末の空白のほかは原文から変えない。 */
export interface Notice {
  title: string;
  text: string;
}

/** リポジトリに置いた原文。file は root からの位置。 */
export interface Original {
  title: string;
  file: string;
}

interface Manifest {
  name?: string;
  version?: string;
}

const modules = `${path.sep}node_modules${path.sep}`;
// 表示の区切り。まとめた一覧を作るときに、ここで分ける。
const marker = '#### sacty-v2 notice: ';

const licenseName = /^(?:licen[cs]e|copying)/i;
const noticeName = /^(?:licen[cs]e|copying|notice|third[-_ ]?party)/i;
const programName = /\.(?:[cm]?[jt]s|json|map)$/i;
// 利用条件の全文にある書き出し。「MIT」のように名前だけを書いた README と区別する。
const fullTerms = /permission is hereby granted|redistribution and use|permission to use, copy/i;

/** 製品の一部として配布する利用条件。files は root からの位置。 */
export async function productNotices(root: string, files: readonly string[]): Promise<Notice[]> {
  const originals = files.map((file) => ({ title: `Sacty v2 (${file})`, file }));
  return savedNotices(root, originals);
}

/** リポジトリに原文を置いた利用条件。 */
export async function savedNotices(root: string, originals: readonly Original[]): Promise<Notice[]> {
  const notices: Notice[] = [];
  for (const { title, file } of originals) {
    const text = await readIfPresent(path.join(root, file));
    if (!text) {
      throw new Error(`${file} がないか、空です。配布元にある利用条件の原文を、そのまま保存してください`);
    }
    notices.push({ title, text });
  }
  return notices;
}

/**
 * files を含むパッケージの表示を、導入済みのパッケージから集める。原文が見つからなければ失敗する。
 * supplements は、パッケージに原文がないときに、配布元から取得した原文を置くディレクトリ。
 */
export async function packageNotices(files: Iterable<string>, supplements: string): Promise<Notice[]> {
  const packages = new Map<string, Set<string>>();
  for (const file of files) {
    const found = locate(file);
    if (found === undefined) continue;
    packages.set(found.base, new Set([...(packages.get(found.base) ?? []), ...found.inner]));
  }

  const notices = new Map<string, string>();
  const missing: string[] = [];
  const add = async (title: string, directory: string): Promise<void> => {
    const supplement = `${title.replace(/[^\w.@-]+/g, '-')}.txt`;
    const text = (await readTerms(directory)) ?? (await readIfPresent(path.join(supplements, supplement)));
    if (!text) missing.push(`${title} → ${path.basename(supplements)}/${supplement}`);
    else mergeNotice(notices, { title, text });
  };
  for (const [base, inner] of packages) {
    const manifest = await readManifest(base);
    if (!manifest?.name || !manifest.version) {
      const label = base.slice(base.lastIndexOf(modules) + 1);
      throw new Error(`依存の名前と版を確かめられません: ${label}`);
    }
    const { name, version } = manifest;
    await add(`${name} ${version}`, base);
    // 別のパッケージを内側に同梱する依存がある。その表示は外側の利用条件に含まれない。
    for (const directory of inner) {
      const nested = await readManifest(directory);
      if (!nested?.name || nested.name === name) continue;
      await add(`${nested.name} ${nested.version ?? `in ${name} ${version}`}`, directory);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `利用条件の全文がない依存があります。配布元の原文を、そのまま次の場所に保存してください:\n${missing.join('\n')}`,
    );
  }
  return [...notices].map(([title, text]) => ({ title, text })).sort((a, b) => (a.title < b.title ? -1 : 1));
}

/** 同じ名前と版の表示を 1 つにする。内容が違えば、別の時点のビルドが混ざっている。 */
export function mergeNotice(notices: Map<string, string>, { title, text }: Notice): void {
  if ((notices.get(title) ?? text) !== text) {
    throw new Error(`${title} の表示が一致しません。依存を入れ直し、すべてビルドし直してください`);
  }
  notices.set(title, text);
}

export function renderNotices(notices: readonly Notice[]): string {
  return notices.map(({ title, text }) => `${marker}${title}\n\n${text}\n`).join('\n');
}

export function parseNotices(text: string): Notice[] {
  const parts = text.split(new RegExp(`^${marker}`, 'm')).slice(1);
  return parts.map((part) => {
    const end = part.indexOf('\n');
    return { title: part.slice(0, end), text: clean(part.slice(end)) };
  });
}

/** プログラムの末尾に付ける形にする。行コメントなので、原文に何があっても実行されない。 */
export function toComment(text: string): string {
  const lines = text.split(/[\n\u2028\u2029]/);
  return lines.map((line) => `// ${line}`.trimEnd()).join('\n') + '\n';
}

/** toComment で付けた部分を取り出す。なければ空文字列。 */
export function fromComment(code: string): string {
  const start = code.indexOf(`\n// ${marker}`);
  if (start === -1) return '';
  return code
    .slice(start + 1)
    .split('\n')
    .map((line) => line.replace(/^\/\/ ?/, ''))
    .join('\n');
}

export async function readIfPresent(file: string): Promise<string | undefined> {
  try {
    return clean(await readFile(file, 'utf8'));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** 改行と行末の空白だけをそろえる。どの配布物から読み戻しても、同じ内容になる。 */
function clean(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/^\n+|\n+$/g, '');
}

/** ファイルを含むパッケージのルートと、そこからファイルに至る途中のディレクトリ。 */
function locate(file: string): { base: string; inner: string[] } | undefined {
  const start = file.lastIndexOf(modules);
  if (start === -1) return undefined;
  const parent = file.slice(0, start + modules.length - 1);
  const parts = file.slice(start + modules.length).split(path.sep);
  const depth = parts[0].startsWith('@') ? 2 : 1;
  const inner = parts.slice(depth, -1).map((_, i) => path.join(parent, ...parts.slice(0, depth + i + 1)));
  return { base: path.join(parent, ...parts.slice(0, depth)), inner };
}

async function readManifest(directory: string): Promise<Manifest | undefined> {
  const text = await readIfPresent(path.join(directory, 'package.json'));
  return text === undefined ? undefined : (JSON.parse(text) as Manifest);
}

/** パッケージにある利用条件と告知の原文。全文がなければ undefined。 */
async function readTerms(directory: string): Promise<string | undefined> {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && !programName.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const chosen = names.filter((name) => noticeName.test(name));
  if (!chosen.some((name) => licenseName.test(name))) {
    const readme = names.find((name) => /^readme(?:\.|$)/i.test(name));
    if (readme === undefined) return undefined;
    const text = await readFile(path.join(directory, readme), 'utf8');
    if (!fullTerms.test(text) || !/copyright/i.test(text)) return undefined;
    chosen.push(readme);
  }
  const texts: string[] = [];
  for (const name of chosen) {
    const text = await readFile(path.join(directory, name), 'utf8');
    texts.push(`[${name}]\n\n${clean(text)}`);
  }
  return texts.join('\n\n');
}
