import { namePattern } from '@sacty/contracts/config';
import { lookup } from '@sacty/system/worktree/files';

import { entries, list, text } from '../load/decode.js';
import { parseYaml } from '../load/yaml.js';
import type { Node } from '../load/yaml.js';
import { LayerError, placeOf, textAt } from './layer.js';
import type { Layer } from './layer.js';

export const manifestFile = 'sacty-context.yaml';

const kinds = ['skills', 'mcp', 'platforms', 'images'] as const;
export type NameKind = (typeof kinds)[number];
type Names = Record<NameKind, string[]>;

export interface Protection {
  locked: Names;
  remove: Names;
  /** Settings without an effect. A misspelled one would otherwise go unnoticed. */
  ignored: string[];
}

/** The fields of a file. One that only has comments is empty, as in a template. */
export function topFields(source: string): [string, Node][] {
  const blank = source.split('\n').every((line) => /^\s*(?:#|$)/.test(line));
  return blank ? [] : entries(parseYaml(source), '');
}

/** The inheritance in the same file belongs to the caller, who has already followed it. */
export function readProtection(layer: Layer): Protection {
  const result: Protection = { locked: noNames(), remove: noNames(), ignored: [] };
  if (lookup(layer.entries, manifestFile) === undefined) return result;
  const source = textAt(layer, manifestFile);
  try {
    for (const [field, node] of topFields(source)) {
      if (field === 'extends') continue;
      if (field !== 'locked' && field !== 'remove') {
        result.ignored.push(shownField(field));
        continue;
      }
      for (const [name, value] of entries(node, field)) {
        const kind = kinds.find((known) => known === name);
        if (kind === undefined) result.ignored.push(`${field}.${shownField(name)}`);
        else result[field][kind] = list(text)(value, `${field}.${kind}`);
      }
    }
  } catch (error) {
    // Without its protections, a layer could be overridden against its intention.
    const reason = error instanceof Error ? error.message : '内容が不正です';
    throw new LayerError(placeOf(layer, manifestFile), reason);
  }
  return result;
}

function noNames(): Names {
  return { skills: [], mcp: [], platforms: [], images: [] };
}

function shownField(name: string): string {
  return namePattern.test(name) ? name : '（表示できない項目）';
}
