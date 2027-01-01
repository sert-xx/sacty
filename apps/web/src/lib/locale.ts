// 画面の言語。依頼や成果の内容、サーバーが返した文、API に送る値は変えない。

import type { ReactNode } from 'react';

export type Locale = 'ja' | 'en';

/** 利用者の選択。browser は、ブラウザーの言語に従う。 */
export type LanguageChoice = Locale | 'browser';

export type Language = { readonly choice: LanguageChoice; readonly locale: Locale };

const storageKey = 'sacty-language';
const listeners = new Set<() => void>();

// 静的に書き出す HTML は日本語にする。startLanguage を呼ぶまで変えず、最初の描画を HTML と一致させる。
let current: Language = { choice: 'browser', locale: 'ja' };

export const language = (): Language => current;

export const locale = (): Locale => current.locale;

/** 今の言語の文。描画時か関数の中で呼ぶ。モジュール直下で呼ぶと、日本語のまま変わらない。 */
export function say(ja: string, en: string): string;
export function say(ja: ReactNode, en: ReactNode): ReactNode;
export function say(ja: ReactNode, en: ReactNode): ReactNode {
  return current.locale === 'en' ? en : ja;
}

/** 固定の表や状態に持っておく文。表示するときに read で今の言語にする。 */
export type Text = { readonly ja: string; readonly en: string };

export const text = (ja: string, en: string): Text => ({ ja, en });

/** 通常の文字列は、利用者やサーバーの文なのでそのまま返す。 */
export const read = (value: Text | string): string =>
  typeof value === 'string' ? value : value[current.locale];

/**
 * 引くたびに、その時の言語で読む表。`Object.keys` と `lookup` は、普通の表と同じように使える。
 * `{ ...表 }` で写すと、写した時の言語の文字列になる。モジュール直下では写さない。
 */
export function names<K extends string>(table: Readonly<Record<K, Text>>): Readonly<Record<K, string>> {
  const named = {} as Record<K, string>;
  for (const key of Object.keys(table) as K[])
    Object.defineProperty(named, key, { enumerable: true, get: () => read(table[key]) });
  return named;
}

/** ブラウザーの優先順で、先にある日本語か英語。どちらもなければ英語、何も分からなければ日本語。 */
export function browserLocale(tags: readonly string[]): Locale {
  for (const tag of tags) {
    const [primary] = tag.toLowerCase().split('-');
    if (primary === 'ja' || primary === 'en') return primary;
  }
  return tags.some(Boolean) ? 'en' : 'ja';
}

function browserTags(): readonly string[] {
  if (typeof window === 'undefined') return [];
  const { language: first, languages } = window.navigator;
  return languages?.length ? languages : [first ?? ''];
}

function apply(choice: LanguageChoice): void {
  const next = choice === 'browser' ? browserLocale(browserTags()) : choice;
  if (choice === current.choice && next === current.locale) return;
  current = { choice, locale: next };
  for (const listener of listeners) listener();
}

function savedChoice(): LanguageChoice {
  try {
    const value = window.localStorage.getItem(storageKey);
    return value === 'ja' || value === 'en' ? value : 'browser';
  } catch {
    return 'browser';
  }
}

function saveChoice(choice: LanguageChoice): void {
  try {
    if (choice === 'browser') window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, choice);
  } catch {
    // 保存できない環境でも、このページを開いている間は選んだ言語を使える。
  }
}

export function setLanguage(choice: LanguageChoice): void {
  saveChoice(choice);
  apply(choice);
}

/** 保存した選択を読み、ブラウザーの言語の変更に従い始める。最初の描画の後に呼ぶ。返り値を呼ぶと終える。 */
export function startLanguage(): () => void {
  apply(savedChoice());
  const follow = () => apply(current.choice);
  window.addEventListener('languagechange', follow);
  return () => window.removeEventListener('languagechange', follow);
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
