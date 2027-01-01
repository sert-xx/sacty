import type { UnavailableFeature } from '@sacty/contracts/config';
import type { ContextWarning } from '@sacty/contracts/task';
import { lookup } from '@sacty/system/worktree/files';

import { entries } from '../load/decode.js';
import { decodeFile, placeOf } from './layer.js';
import type { Layer } from './layer.js';
import { topFields } from './manifest.js';
import type { NameKind, Protection } from './manifest.js';
import { Registry } from './registry.js';
import type { Definition } from './registry.js';

interface FeatureFile {
  path: string;
  /** The only field at the top of the file. */
  field: string;
  /** How sacty-context.yaml refers to the names. */
  names: Exclude<NameKind, 'skills'>;
  kind: UnavailableFeature['kind'];
  advice: string;
}

const connection =
  'この接続は使いません。照会が必要な依頼は保留になります。人が確かめた結果を回答するか、依頼の範囲を狭めてください';

export const featureFiles: readonly FeatureFile[] = [
  { path: 'mcp.yaml', field: 'servers', names: 'mcp', kind: 'mcp', advice: connection },
  { path: 'platforms.yaml', field: 'platforms', names: 'platforms', kind: 'platform', advice: connection },
  {
    path: 'images.yaml',
    field: 'images',
    names: 'images',
    kind: 'image',
    advice:
      'この定義からイメージは作りません。運用者が登録した作業環境から選びます。必要な道具がなければ、運用者に登録を依頼してください',
  },
];

/**
 * Names what the layers describe and what does not exist here. Nothing else of
 * these files is kept, because they can hold connections and secrets. A broken
 * one does not stop the work that never needs it.
 */
export function readFeatures(layers: readonly { layer: Layer; protection: Protection }[]): {
  unavailable: UnavailableFeature[];
  warnings: ContextWarning[];
} {
  const unavailable: UnavailableFeature[] = [];
  const warnings: ContextWarning[] = [];
  for (const file of featureFiles) {
    const { kind, names, advice } = file;
    const registry = new Registry<Definition>();
    const unnamed = new Set<string>();
    for (const { layer, protection } of layers) {
      const source = placeOf(layer, file.path);
      for (const name of protection.remove[names]) registry.remove(name, layer.source);
      for (const name of readNames(layer, file)) {
        if (name === undefined) unnamed.add(source);
        else registry.define({ name, item: { source, use: 'adopted' } });
      }
      for (const name of protection.locked[names]) registry.protect(name, layer.source);
    }
    const named = registry.values().map(({ name, item }) => ({ kind, name, source: item.source }));
    const found: UnavailableFeature[] = [...named, ...[...unnamed].map((source) => ({ kind, source }))];
    unavailable.push(...found);
    for (const source of new Set(found.map((feature) => feature.source))) {
      warnings.push({ source, message: advice });
    }
  }
  return { unavailable, warnings };
}

/** An undefined name stands for content that cannot be read or shown. */
function readNames(layer: Layer, { path, field }: FeatureFile): (string | undefined)[] {
  const entry = lookup(layer.entries, path);
  if (entry === undefined) return [];
  const text = typeof entry === 'string' ? undefined : decodeFile(entry);
  if (text === undefined) return [undefined];
  try {
    return topFields(text).flatMap(([name, node]) =>
      name === field
        ? entries(node, field).map(([item]) => (/^[\w.-]{1,63}$/.test(item) ? item : undefined))
        : [undefined],
    );
  } catch {
    return [undefined];
  }
}
