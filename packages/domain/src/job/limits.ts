const mebibyte = 1024 * 1024;

export const maxFile = 4 * mebibyte;
export const maxTotal = 32 * mebibyte;
export const maxFiles = 20_000;
/**
 * A replacement can remove every old path and add an entirely new set. There is
 * no separate budget for changes below the two limits of a tree.
 */
export const maxChanges = 2 * maxFiles;
export const maxPatch = 2 * mebibyte;
export const maxPath = 768;

export type LimitKind = 'file' | 'total' | 'count' | 'patch';

const messages: Readonly<Record<LimitKind, string>> = {
  file: `1 ファイルの上限 ${maxFile / mebibyte} MiB を超えています。大きなファイルを送信対象から外すか、変更量を減らしてください。`,
  total: `合計の上限 ${maxTotal / mebibyte} MiB を超えています。変更量を減らすか、source_paths を絞って新しく依頼してください。`,
  count: `ファイル数の上限 ${maxFiles} 件を超えています。対象を減らすか、source_paths を絞って新しく依頼してください。`,
  patch: `パッチの容量 ${maxPatch / mebibyte} MiB を超えました。生成物を除くか、変更対象を調整してください。`,
};

export class LimitError extends Error {
  readonly kind: LimitKind;

  constructor(kind: LimitKind) {
    super(messages[kind]);
    this.name = 'LimitError';
    this.kind = kind;
  }
}

/**
 * Only known diagnostics are exposed. Any wrapping error may contain paths or
 * other untrusted input, so its own message is never returned.
 */
export function limitMessage(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 16 && current instanceof Error; depth++) {
    if (current instanceof LimitError) return messages[current.kind];
    current = current.cause;
  }
  return '';
}

export function checkSize(size: number, total: number): void {
  if (size > maxFile) throw new LimitError('file');
  if (size > maxTotal - total) throw new LimitError('total');
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text);
}
