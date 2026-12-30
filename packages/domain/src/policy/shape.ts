export type Guard<T> = (value: unknown) => value is T;
type Check = (value: unknown) => boolean;

/**
 * T with every choice of strings widened to string. The rules compare those
 * themselves, so that each wrong choice gets its own explanation.
 */
export type Loose<T> = T extends string
  ? string
  : T extends readonly (infer Item)[]
    ? Loose<Item>[]
    : T extends object
      ? { [Key in keyof T]: Loose<T[Key]> }
      : T;

type OptionalKey<T> = {
  [Key in keyof T]-?: Partial<Pick<T, Key>> extends Pick<T, Key> ? Key : never;
}[keyof T];
type RequiredKey<T> = Exclude<keyof T, OptionalKey<T>>;

export function text(value: unknown): value is string {
  return typeof value === 'string';
}

export function integer(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

export function flag(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function list<T>(item: Guard<T>): Guard<T[]> {
  return (value: unknown): value is T[] => Array.isArray(value) && value.every((entry) => item(entry));
}

export function dictionary<T>(item: Guard<T>): Guard<Record<string, T>> {
  return (value: unknown): value is Record<string, T> =>
    isObject(value) && Object.values(value).every((entry) => item(entry));
}

/** Accepts exactly the fields of T. A field set to undefined counts as absent. */
export function shape<T extends object>(
  required: { [Key in RequiredKey<T>]: Guard<Loose<T[Key]>> },
  optional: { [Key in OptionalKey<T>]: Guard<Loose<Exclude<T[Key], undefined>>> },
): Guard<Loose<T>> {
  const needed: Readonly<Record<string, Check>> = required;
  const extra: Readonly<Record<string, Check>> = optional;
  return (value: unknown): value is Loose<T> => {
    if (!isObject(value)) return false;
    if (Object.keys(needed).some((name) => lookup(value, name) === undefined)) return false;
    return Object.entries(value).every(([name, field]) => {
      if (field === undefined) return true;
      const check = lookup(needed, name) ?? lookup(extra, name);
      return check !== undefined && check(field);
    });
  };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads only the entries of the table itself, because a name can come from outside. */
export function lookup<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}
