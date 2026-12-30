import type { Sample } from '@sacty/contracts/job';
import { canonicalJson, parseJson } from '@sacty/contracts/json';
import { maxOperation } from '@sacty/contracts/policy';
import type { BehaviorRun } from '@sacty/contracts/task';
import { BehaviorStatus } from '@sacty/contracts/task';

import { short } from '../policy.js';
import { comparable, confirmedValue } from './run.js';

/**
 * The leaf values of a confirmed measurement as JSON text. The keys are JSON
 * Pointers into the value, never paths on disk. A missing field has no entry,
 * which is distinct from null.
 */
export function measuredFields(sample: Sample | undefined): Map<string, string> {
  const fields = new Map<string, string>();
  const visit = (pointer: string, value: unknown): void => {
    const children = isContainer(value) ? childrenOf(value) : new Map<string, unknown>();
    for (const [name, child] of children) {
      visit(`${pointer}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`, child);
    }
    if (children.size === 0 && pointer !== '') fields.set(pointer, canonicalJson(value));
  };
  const text = confirmedValue(sample);
  if (text !== undefined) visit('', parseJson(text));
  return fields;
}

/**
 * Accepts distinct leaf values that exist in at least one version. A model
 * writes the keys and the measured command chooses the field names, so names
 * that cannot be shown safely are rejected as well.
 */
export function canWatch(run: BehaviorRun | undefined, keys: readonly string[]): boolean {
  if (run === undefined || !comparable(run)) return false;
  const available = new Set([...measuredFields(run.before).keys(), ...measuredFields(run.after).keys()]);
  return keys.every((key) => short(key, maxOperation) && available.delete(key));
}

/**
 * Reports whether every value that led to a fix is still present and differs
 * from that earlier run. Another value that moved, or a value that was removed,
 * says nothing about the problem. Movement is evidence, not proof of a fix.
 */
export function movedSince(run: BehaviorRun, old: BehaviorRun, watch: readonly string[] = []): boolean {
  if (!comparable(run) || confirmedValue(old.after) === undefined) return false;
  const keys = watch.length > 0 ? watch : suspects(old);
  const then = measuredFields(old.after);
  const now = measuredFields(run.after);
  return keys.length > 0 && keys.every((key) => now.has(key) && now.get(key) !== then.get(key));
}

/** Stands in for a fix that named no values: every difference, or every field if there was none. */
function suspects(run: BehaviorRun): string[] {
  const before = measuredFields(run.before);
  const after = measuredFields(run.after);
  const all = new Set([...before.keys(), ...after.keys()]);
  const different = [...all].filter((key) => before.get(key) !== after.get(key));
  return different.length > 0 ? different : [...after.keys()];
}

/** One place where the versions differ, as JSON text. A missing field is absent, unlike null. */
export interface Change {
  path: string;
  before?: string;
  after?: string;
}

/** Lists every difference in a stable order. */
export function measuredChanges(run: BehaviorRun): Change[] {
  const before = confirmedValue(run.before);
  const after = confirmedValue(run.after);
  if (run.status !== BehaviorStatus.different || before === undefined || after === undefined) return [];
  const changes: Change[] = [];
  const visit = (path: string, left: unknown, right: unknown): void => {
    const change: Change = { path };
    if (left !== undefined) change.before = canonicalJson(left);
    if (right !== undefined) change.after = canonicalJson(right);
    if (change.before === change.after) return;
    if (!isContainer(left) || !isContainer(right) || Array.isArray(left) !== Array.isArray(right)) {
      changes.push(change);
      return;
    }
    const [a, b] = [childrenOf(left), childrenOf(right)];
    const names = [...new Set([...a.keys(), ...b.keys()])];
    // The positions of an array are already in order.
    if (!Array.isArray(left)) names.sort();
    for (const name of names) {
      visit(`${path}[${Array.isArray(left) ? name : JSON.stringify(name)}]`, a.get(name), b.get(name));
    }
  };
  visit('$', parseJson(before), parseJson(after));
  return changes;
}

function isContainer(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function childrenOf(value: object): Map<string, unknown> {
  return new Map<string, unknown>(Object.entries(value));
}
