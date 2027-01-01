import { type Text, text } from '@/lib/locale';

export type LineKind = 'add' | 'delete' | 'context' | 'hunk' | 'meta';

export interface PatchLine {
  kind: LineKind;
  text: string;
  before?: number;
  after?: number;
}

export interface PatchFile {
  path: string;
  previous?: string;
  change: 'added' | 'deleted' | 'renamed' | 'modified';
  added: number;
  deleted: number;
  lines: readonly PatchLine[];
  // 表示の上限を超えて省いた行数。
  omitted: number;
}

export const MAX_LINES = 4000;
const OPEN_LINES = 2000;

export const CHANGE_NAMES: Readonly<Record<PatchFile['change'], Text>> = {
  added: text('追加', 'Added'),
  deleted: text('削除', 'Deleted'),
  renamed: text('名前変更', 'Renamed'),
  modified: text('変更', 'Modified'),
};

// 空白を含む名前の後ろに git が付けるタブは名前に含めない。
function headerPath(line: string, prefix: string): string | undefined {
  const value = line.slice(prefix.length).replace(/\t$/, '');
  return value === '/dev/null' || value.startsWith('"') ? undefined : value;
}

function parseFile(chunk: string, fallback: string | undefined): PatchFile {
  const source = chunk.split('\n');
  if (source.at(-1) === '') source.pop();
  const lines: PatchLine[] = [];
  let change: PatchFile['change'] = 'modified';
  let oldPath: string | undefined;
  let newPath: string | undefined;
  let before = 0;
  let after = 0;
  let added = 0;
  let deleted = 0;
  let inHunk = false;

  for (const text of source) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: 'hunk', text });
    } else if (inHunk) {
      // ここでは「--- 」で始まる行も、削除された本文として数える。
      if (text.startsWith('+')) {
        added += 1;
        lines.push({ kind: 'add', text, after: after++ });
      } else if (text.startsWith('-')) {
        deleted += 1;
        lines.push({ kind: 'delete', text, before: before++ });
      } else if (text.startsWith('\\')) {
        lines.push({ kind: 'meta', text });
      } else {
        lines.push({ kind: 'context', text, before: before++, after: after++ });
      }
    } else if (text.startsWith('--- ')) {
      oldPath = headerPath(text, text.startsWith('--- a/') ? '--- a/' : '--- ');
    } else if (text.startsWith('+++ ')) {
      newPath = headerPath(text, text.startsWith('+++ b/') ? '+++ b/' : '+++ ');
    } else if (text.startsWith('rename from ')) {
      change = 'renamed';
      oldPath = headerPath(text, 'rename from ');
    } else if (text.startsWith('rename to ')) {
      newPath = headerPath(text, 'rename to ');
    } else if (!text.startsWith('diff --git ') && !text.startsWith('index ')) {
      if (text.startsWith('new file mode ')) change = 'added';
      if (text.startsWith('deleted file mode ')) change = 'deleted';
      lines.push({ kind: 'meta', text });
    }
  }

  const path = newPath ?? oldPath ?? fallback ?? source[0] ?? '';
  return {
    path,
    previous: change === 'renamed' && oldPath !== path ? oldPath : undefined,
    change,
    added,
    deleted,
    lines: lines.slice(0, MAX_LINES),
    omitted: Math.max(0, lines.length - MAX_LINES),
  };
}

export function parsePatch(patch: string, paths: readonly string[] = []): PatchFile[] {
  const chunks = patch.split(/(?=^diff --git )/m).filter((chunk) => chunk.trim() !== '');
  // 件数が合わないときに名前を順番だけで当てはめると、別のファイル名を示してしまう。
  const aligned = chunks.length === paths.length;
  return chunks.map((chunk, index) => parseFile(chunk, aligned ? paths[index] : undefined));
}

// 大きな差分で画面が固まらないよう、先頭から一定の行数までを開いておく。
export function initiallyOpen(files: readonly PatchFile[]): boolean[] {
  let total = 0;
  return files.map((file, index) => {
    total += file.lines.length;
    return index === 0 || total <= OPEN_LINES;
  });
}
