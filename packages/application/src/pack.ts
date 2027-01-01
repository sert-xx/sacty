/**
 * The files of packed skills. A task stores each pack once, under the digest
 * that its guidance names. Every environment of the task loads it once, and no
 * request carries it again.
 */
import type { Bundle, Config } from '@sacty/contracts/config';
import { parseJson } from '@sacty/contracts/json';
import { isStoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type { Pinned, Task } from '@sacty/contracts/task';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles, packDigest } from '@sacty/domain/job';
import { lookup } from '@sacty/domain/policy/shape';
import { holdsPack } from '@sacty/domain/project';

import { ApplicationError } from './errors.js';
import { evidence } from './evidence.js';
import type { Dependencies } from './service.js';

export const packUnsupported =
  '補助ファイルのあるスキルは、タスクの実行環境を共有する実行先だけで使えます。実行先に workspace: task を設定するか、別の実行先を選んでください';

/** The pack that the guidance names. All stages share it, because an environment only holds one. */
export function packOf(context: Bundle): string | undefined {
  const [pack, ...others] = new Set(Object.values(context).flatMap((material) => material?.pack ?? []));
  if (others.length > 0) throw new ApplicationError('snapshot');
  return pack;
}

/**
 * The backends that accept requests with this guidance, the default one first.
 * Undefined if the guidance has no pack or if every backend can hold it.
 */
export function packBackends({ backends = {}, defaults }: Config, stages: Bundle): string[] | undefined {
  if (packOf(stages) === undefined) return undefined;
  const names = Object.keys(backends).sort();
  const able = names.filter((name) => holdsPack(backends[name]));
  if (able.length === names.length) return undefined;
  return able.sort((a, b) => Number(b === defaults.backend) - Number(a === defaults.backend));
}

/**
 * Prepares the packs of a new task for its first save, including those of every
 * option that can still be chosen. `packs` has the files by their digest.
 */
export function packObjects(
  { backend, context, selection }: Pick<Pinned, 'backend' | 'context' | 'selection'>,
  packs: Readonly<Record<string, Files>>,
): StoredObject[] {
  const options = Object.values(selection?.contexts ?? {}).map(({ stages }) => stages);
  const named = new Set([context, ...options].flatMap((bundle) => packOf(bundle) ?? []));
  if (named.size > 0 && !holdsPack(backend)) throw new ApplicationError('scope', packUnsupported);
  return [...named].map((pack) => {
    const files = lookup(packs, pack);
    if (files === undefined || !identifies(pack, files)) {
      throw new ApplicationError('snapshot', 'スキルの補助ファイルを固定できません。もう一度依頼してください');
    }
    return evidence(`pack/${pack}`, files);
  });
}

/** Reads the files of a pack. Rejects with `snapshot` if they are missing or altered. */
export async function readPack(
  { store }: { store: Pick<Dependencies['store'], 'object'> },
  { id }: Pick<Task, 'id'>,
  pack: string,
): Promise<Files> {
  let data: Uint8Array;
  try {
    data = await store.object(id, `pack/${pack}`);
  } catch (error) {
    // A failed connection says nothing about the files.
    if (!isStoreError(error, 'not_found') && !isStoreError(error, 'damaged')) throw error;
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
  const files = decode(data);
  if (files === undefined || !identifies(pack, files)) throw new ApplicationError('snapshot');
  return files;
}

function decode(data: Uint8Array): Files | undefined {
  try {
    return parseJson(new TextDecoder().decode(data)) as Files;
  } catch {
    return undefined;
  }
}

/** Unlike other originals, a pack is named by its description, which the runtime can repeat. */
function identifies(pack: string, files: Files): boolean {
  try {
    return packDigest(describeFiles(files)) === pack;
  } catch {
    // Altered content does not even have to describe files.
    return false;
  }
}
