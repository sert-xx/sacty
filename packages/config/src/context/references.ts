import { namePattern } from '@sacty/contracts/config';
import type { References } from '@sacty/contracts/config';

import { mergeReferences } from '../load/context.js';

/** Only the operator can allow a reference. A document can never add one. */
export function permitted(used: Required<References>, allow: Required<References>): boolean {
  const within = (names: readonly string[], allowed: readonly string[]): boolean =>
    names.every((name) => namePattern.test(name) && allowed.includes(name));
  return (
    within(used.mcp, allow.mcp) &&
    within(used.services, allow.services) &&
    within(used.environments, allow.environments)
  );
}

/** Tools and services add up, but each layer can only narrow the environments. */
export function combineReferences(
  current: Required<References>,
  added: Required<References>,
): Required<References> {
  const combined = mergeReferences(current, added);
  if (current.environments.length === 0 || added.environments.length === 0) return combined;
  const environments = current.environments.filter((name) => added.environments.includes(name));
  if (environments.length === 0) throw new Error('共通して使用できる作業環境がありません');
  return { ...combined, environments };
}
