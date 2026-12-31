// 公開する資料の一覧と、Markdown から検査するものを取り出す関数。
import { globSync } from 'node:fs';
import { root } from '../bundle.js';
import type { Language } from './screen.js';

/** 公開する資料。docs/pbi は作業用で、検査も配布もしない。 */
export const documents = [
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'START.md',
  'assets/review/README.md',
  ...globSync(['docs/*.md', 'docs/{spec,user}/*.md', 'docker/images/*.md'], { cwd: root }),
];

export const languageOf = (document: string): Language => (document.endsWith('.en.md') ? 'en' : 'ja');

/** 正規表現の最初の括弧に一致した文字列を、出てくる順に返す。 */
export const capture = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map(([, value]) => value);

/** リンクと図版の参照先。大きさを決めるために HTML で書いたものも含む。 */
export const linksOf = (text: string): string[] => [
  ...capture(text, /\]\(<?([^)\s>]+)>?(?:\s+"[^"\n]*")?\)/g),
  ...capture(text, /<(?:a|img|source)\s[^>]*?\b(?:href|src|srcset)="([^"\s]+)/g),
];

interface Image {
  /** 図版を見られない人が、代わりに読む文。 */
  alt: string;
  file: string;
}

export function imagesOf(text: string): Image[] {
  const attribute = (tag: string, name: string): string =>
    new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
  return [
    ...[...text.matchAll(/!\[([^\]\n]*)\]\(<?([^)\s>]+)/g)].map(([, alt, file]) => ({ alt, file })),
    ...[...text.matchAll(/<img\s[^>]*>/g)].map(([tag]) => ({
      alt: attribute(tag, 'alt'),
      file: attribute(tag, 'src'),
    })),
  ];
}

/** 見出しの行。コードの中の # は、見出しではない。 */
export const headingsOf = (text: string): string[] =>
  capture(text.replace(/^ *```[^]*?^ *```$/gm, ''), /^(#{1,6} .+)$/gm);

/** 文ではない太字。操作の案内では、画面の名称を指す。 */
export const boldNames = (text: string): string[] =>
  capture(text, /\*\*([^*\n]+)\*\*/g).filter((bold) => !/[。.]$/.test(bold));
