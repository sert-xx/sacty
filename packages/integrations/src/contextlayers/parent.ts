import { posix } from 'node:path';

import { entries, text } from '@sacty/config/load/decode';
import type { Node } from '@sacty/config/load/yaml';
import { LayerError } from '@sacty/config/sacty-v1';
import type { Layer } from '@sacty/config/sacty-v1';
import { placeOf, textAt } from '@sacty/config/sacty-v1/layer';
import { manifestFile, topFields } from '@sacty/config/sacty-v1/manifest';

import { GitSourceError } from '../gitsource/error.js';
import { pathParts } from '../gitsource/source.js';

export interface ParentLocation {
  /** As written. Absent if the parent is in the same version of the same repository. */
  repository?: string;
  ref?: string;
  directory: string;
}

const parentFields = ['repo', 'ref', 'path'] as const;

/** The normal form of a directory inside a repository. The root is empty. */
export function directoryOf(path: string): string {
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(path)) {
    throw new GitSourceError('invalid', undefined, 'フォルダーのパスに使えない文字があります');
  }
  return pathParts(path).join('/');
}

/** Where a layer inherits from. An error names the file but never the value, which can hold a token. */
export function readParent(layer: Layer, directory: string): ParentLocation | undefined {
  if (!Object.hasOwn(layer.entries, manifestFile)) return undefined;
  const source = textAt(layer, manifestFile);
  try {
    const written = topFields(source).find(([field]) => field === 'extends');
    return written === undefined ? undefined : readExtends(written[1], directory);
  } catch (error) {
    throw manifestError(layer, error instanceof Error ? error.message : '内容が不正です');
  }
}

export function manifestError(layer: Layer, reason: string): LayerError {
  return new LayerError(placeOf(layer, manifestFile), reason);
}

function readExtends(node: Node, directory: string): ParentLocation {
  if (node.kind === 'map') return readFields(node);
  const value = text(node, 'extends').trim();
  if (/^\.\.?(?:\/|$)/.test(value)) return { directory: directoryOf(posix.join(directory, value)) };
  const hash = value.lastIndexOf('#');
  return hash > 0 ? locate(value.slice(0, hash), value.slice(hash + 1)) : locate(value);
}

function readFields(node: Node): ParentLocation {
  const written: Partial<Record<(typeof parentFields)[number], string>> = {};
  for (const [name, value] of entries(node, 'extends')) {
    const field = parentFields.find((known) => known === name);
    if (field === undefined) throw new Error('extends に書ける項目は repo、ref、path だけです');
    written[field] = text(value, `extends.${field}`).trim();
  }
  const { repo = '', ref, path = '' } = written;
  return locate(repo, ref, path);
}

function locate(repository: string, ref = '', path = ''): ParentLocation {
  if (repository === '') {
    throw new Error('extends に親のリポジトリの URL か、./ または ../ で始まるパスを指定してください');
  }
  const directory = directoryOf(path);
  return ref === '' ? { repository, directory } : { repository, ref, directory };
}
