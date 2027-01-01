import { namePattern } from '@sacty/contracts/config';
import { lookup } from '@sacty/system/worktree/files';

import type { Node } from './yaml.js';

/** Reads one value. The path only names it in an error. */
export type Decoder<T> = (node: Node, path: string) => T;

type Schema<T> = { readonly [Name in keyof T]-?: Decoder<NonNullable<T[Name]>> };

/** The path of an entry for an error. A name in the wrong format could be anything, so it is not repeated. */
export function at(path: string, name: string): string {
  const shown = namePattern.test(name) ? name : '（不正な名前）';
  return path === '' ? shown : `${path}.${shown}`;
}

export function wrong(path: string, expected: string): Error {
  return new Error(`${path === '' ? '設定' : path} には${expected}を指定してください`);
}

/** Written without a value. An empty string is not a value for any field. */
function blank(node: Node): boolean {
  return node.kind === 'scalar' && (node.value === null || node.value === '');
}

/** Numbers are accepted as they were written, for example in an argument or an ID. */
export const text: Decoder<string> = (node, path) => {
  if (node.kind !== 'scalar' || node.value === null) throw wrong(path, '文字列');
  return node.text;
};

export const integer: Decoder<number> = (node, path) => {
  if (node.kind !== 'scalar' || typeof node.value !== 'number' || !Number.isSafeInteger(node.value)) {
    throw wrong(path, '整数');
  }
  return node.value;
};

export const flag: Decoder<boolean> = (node, path) => {
  if (node.kind !== 'scalar' || typeof node.value !== 'boolean') throw wrong(path, ' true または false ');
  return node.value;
};

export function oneOf<T extends string>(...values: readonly T[]): Decoder<T> {
  return (node, path) => {
    const value = values.find((allowed) => node.kind === 'scalar' && node.text === allowed);
    if (value === undefined)
      throw wrong(path, ` ${values.join('、')} ${values.length > 1 ? 'のいずれか' : ''}`);
    return value;
  };
}

export function list<T>(item: Decoder<T>): Decoder<T[]> {
  return (node, path) => {
    if (node.kind !== 'list') throw wrong(path, '一覧');
    return node.items.map((entry, index) => item(entry, `${path}[${index + 1}]`));
  };
}

/** The written fields of a map. An empty value is an empty map. */
export function entries(node: Node, path: string): [string, Node][] {
  if (blank(node)) return [];
  if (node.kind !== 'map') throw wrong(path, '項目の集まり');
  return [...node.fields];
}

/** Entries under names that the operator chooses. */
export function named<T>(item: Decoder<T>): Decoder<Record<string, T>> {
  return (node, path) =>
    Object.fromEntries(
      entries(node, path).map(([name, value]) => {
        if (!namePattern.test(name)) {
          throw new Error(
            `${path} に不正な名前があります。英数字で始め、英数字と . _ - だけを63文字以内で使ってください`,
          );
        }
        return [name, item(value, at(path, name))];
      }),
    );
}

/**
 * Exactly the fields of T, each of them optional. The compiler requires a
 * decoder for every field. A blank field counts as omitted.
 */
export function fields<T extends object>(schema: Schema<T>): Decoder<Partial<T>>;
export function fields(schema: Readonly<Record<string, Decoder<unknown>>>): Decoder<object> {
  return (node, path) => {
    const found: [string, unknown][] = [];
    for (const [name, value] of entries(node, path)) {
      const decode = lookup(schema, name);
      if (decode === undefined)
        throw new Error(`${at(path, name)} は未定義の項目です。つづりと位置を確認してください`);
      if (!blank(value)) found.push([name, decode(value, at(path, name))]);
    }
    return Object.fromEntries(found);
  };
}

/** Supplies the required fields, so that the rules can judge a missing one. */
export function complete<T extends object>(decode: Decoder<Partial<T>>, missing: T): Decoder<T> {
  return (node, path) => ({ ...missing, ...decode(node, path) });
}

/** Rejects a blank value where an omission would grant more than was written. */
export function explicit<T>(decode: Decoder<T>, ...names: readonly string[]): Decoder<T> {
  return (node, path) => {
    for (const [name, value] of entries(node, path)) {
      if (names.includes(name) && blank(value)) {
        throw new Error(
          `${at(path, name)} の値がありません。空欄や null は使えません。指定しない場合は項目ごと削除してください`,
        );
      }
    }
    return decode(node, path);
  };
}

/** Runs one step per entry and names the entry in an error. */
export function each<T, Result>(
  path: string,
  table: Readonly<Record<string, T>>,
  step: (value: T, name: string) => Result,
): Record<string, Result> {
  return Object.fromEntries(
    Object.entries(table).map(([name, value]) => {
      try {
        return [name, step(value, name)];
      } catch (error) {
        const reason = error instanceof Error ? error.message : '設定が不正です';
        throw new Error(`${path}.${name}: ${reason}`, { cause: error });
      }
    }),
  );
}
