import { canonicalJson, parseJson } from '@sacty/contracts/json';
import { maxOperation } from '@sacty/contracts/policy';

import { isObject } from './shape.js';

/**
 * Normalizes the JSON object of an operation or of its measured result, so that
 * equal content gives equal text. Returns undefined for anything ambiguous.
 */
export function canonicalObject(raw: string): string | undefined {
  if (Buffer.byteLength(raw) > maxOperation) return undefined;
  let value: string;
  try {
    const parsed = parseJson(raw);
    if (!isObject(parsed)) return undefined;
    value = canonicalJson(parsed);
  } catch {
    return undefined;
  }
  return Buffer.byteLength(value) > maxOperation ? undefined : value;
}
