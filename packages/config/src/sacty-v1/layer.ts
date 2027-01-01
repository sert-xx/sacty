import type { File } from '@sacty/contracts/worktree';
import { lookup } from '@sacty/system/worktree/files';

import { decodeText } from '../context/normalize.js';

/**
 * One item of a layer. A file that is not needed stays unread, because it can
 * hold a credential. A pointer stands for a file whose content is in Git LFS.
 * Anything that is not a file is reported and never followed.
 */
export type LayerEntry = File | 'unread' | 'pointer' | 'link' | 'submodule' | 'other';

/** One directory of guidance at a fixed version. */
export interface Layer {
  /** Names the layer in every record. Neither a credential nor a path on the host. */
  source: string;
  /** By the path relative to the directory of the layer. */
  entries: Readonly<Record<string, LayerEntry>>;
}

/** Stops the composition. The message can be shown to people as it is. */
export class LayerError extends Error {
  constructor(place: string, reason: string) {
    super(`${place}: ${reason}`);
    this.name = 'LayerError';
  }
}

export const pointerText =
  'Git LFS の本文は取得できません。通常のファイルとして Git に登録するか、手元の規約なら先に本文を取り込んでください';

const obstacles: Readonly<Record<Exclude<LayerEntry, File>, string>> = {
  unread: '内容を読み取れません。容量と読取の権限を確認してください',
  pointer: `${pointerText}。不要なスキルなら、下位の層の remove.skills で除けます`,
  link: 'リンクは使えません。通常のファイルかフォルダーにしてください',
  submodule: 'サブモジュールを取り込めていません。取得元と固定されたコミットを確認してください',
  other: '通常のファイルではないか、名前が UTF-8 ではありません',
};

/** Names from Git can contain anything, for example a line break. */
export function shown(name: string): string {
  return /^[^\p{C}\p{Zl}\p{Zp}]{1,300}$/u.test(name) ? name : '（表示できない名前）';
}

/** The first names of a list, so that a notice stays short. */
export function listed(names: readonly string[]): string {
  const first = names.slice(0, 3).map(shown).join('、');
  return names.length > 3 ? `${first} ほか ${names.length - 3} 件` : first;
}

export function placeOf({ source }: Layer, path: string): string {
  return `${source}/${shown(path)}`;
}

export function rejectObstacle(layer: Layer, path: string, obstacle: Exclude<LayerEntry, File>): never {
  throw new LayerError(placeOf(layer, path), obstacles[obstacle]);
}

/** A file that the result depends on. */
export function fileAt(layer: Layer, path: string): File {
  const entry = lookup(layer.entries, path) ?? 'unread';
  return typeof entry === 'string' ? rejectObstacle(layer, path, entry) : entry;
}

/** Returns nothing for a binary file. */
export function decodeFile({ data }: File): string | undefined {
  const text = decodeText(Buffer.from(data, 'base64'));
  return text?.includes('\0') ? undefined : text;
}

export function textAt(layer: Layer, path: string): string {
  const text = decodeFile(fileAt(layer, path));
  if (text === undefined) throw new LayerError(placeOf(layer, path), 'UTF-8 のテキストにしてください');
  return text;
}
