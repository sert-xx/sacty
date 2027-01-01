import { read, text } from './locale';
import type { Creator } from './types';

// サーバーが付ける既定の名前。日本語は apps/control の localCreator と serviceCreator にそろえる。
const defaults = [
  { id: 'local', source: 'local', name: text('ローカル利用者', 'Local user') },
  { id: 'shared-token', source: 'service', name: text('共有トークン', 'Shared token') },
];

/** 画面に出す名前。人が決めた名前は訳さず、Sacty が付けた既定の名前だけを今の言語にする。 */
export function shownName({ id, name, source }: Creator): string {
  const known = defaults.find((each) => each.id === id && each.source === source && each.name.ja === name);
  return known ? read(known.name) : name;
}

/** 検索で照合する名前。記録された名前に、画面に出す名前が違えば加える。 */
export function searchNames(creator: Creator): string[] {
  return [...new Set([creator.name, shownName(creator)])];
}
