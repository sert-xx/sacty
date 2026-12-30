import { isObject, lookup, type Guard } from '../policy/shape.js';

type OptionalKey<T> = {
  [Key in keyof T]-?: Partial<Pick<T, Key>> extends Pick<T, Key> ? Key : never;
}[keyof T];
type RequiredKey<T> = Exclude<keyof T, OptionalKey<T>>;
type Check = (value: unknown) => boolean;

/** Unpaired surrogates have no UTF-8 form, so such text cannot be sent unchanged. */
export function text(value: unknown): value is string {
  return typeof value === 'string' && !/\p{Surrogate}/u.test(value);
}

export function amount(value: unknown): value is number {
  return Number.isFinite(value);
}

export function oneOf<T extends string | number | boolean>(...values: readonly T[]): Guard<T> {
  const allowed: ReadonlySet<unknown> = new Set(values);
  return (value: unknown): value is T => allowed.has(value);
}

export function nullable<T>(item: Guard<T>): Guard<T | null> {
  return (value: unknown): value is T | null => value === null || item(value);
}

/**
 * Accepts exactly the fields of T, including the choices of each string. The
 * compiler requires a guard for every field. A field set to undefined counts as
 * absent, because it disappears when it is encoded.
 */
export function exact<T extends object>(
  required: { [Key in RequiredKey<T>]: Guard<T[Key]> },
  optional: { [Key in OptionalKey<T>]: Guard<Exclude<T[Key], undefined>> },
): Guard<T> {
  const needed: Readonly<Record<string, Check>> = required;
  const extra: Readonly<Record<string, Check>> = optional;
  return (value: unknown): value is T => {
    if (!isObject(value)) return false;
    if (Object.keys(needed).some((name) => lookup(value, name) === undefined)) return false;
    return Object.entries(value).every(([name, field]) => {
      if (field === undefined) return true;
      return (lookup(needed, name) ?? lookup(extra, name))?.(field) === true;
    });
  };
}
