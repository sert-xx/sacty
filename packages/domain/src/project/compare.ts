import { canonicalJson } from '@sacty/contracts/json';

/** Compares plain data by its content. A field set to undefined counts as absent. */
export function same(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** Every argument counts, because one more flag can turn a check into another. */
export function includes(commands: readonly string[][], command: readonly string[]): boolean {
  return commands.some((item) => same(item, command));
}
