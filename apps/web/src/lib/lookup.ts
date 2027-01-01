/** 応答の値で表を引く。表にない値は、`constructor` のような継承した名前も含めて undefined になる。 */
export function lookup<T>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined {
  return key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}
