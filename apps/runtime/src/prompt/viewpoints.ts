import { readFileSync } from 'node:fs';

import type { Request } from '@sacty/contracts/job';
import type { Lens } from '@sacty/contracts/policy';
import { validLens } from '@sacty/domain/policy';

import { patchFiles } from '../invocation/prohibitions.js';

/** The JSON of `readReferences`. The build sets it, because the program is shipped as one file. */
declare const SACTY_VIEWPOINTS: string | undefined;

type Assignment = Readonly<Record<Lens, readonly string[]>>;

/** Each viewpoint has one session, so that no two of them do the same work. */
const code: Assignment = {
  acceptance: ['C-1', 'C-2', 'C-4'],
  scope: ['C-15', 'X-1'],
  maintenance: ['C-6', 'C-18'],
};
const documents: Assignment = {
  acceptance: ['U-1', 'U-2'],
  scope: ['X-1'],
  maintenance: ['U-3', 'U-4', 'U-6'],
};

const documentName = /\.(?:adoc|markdown|mdx?|rst)$/i;

/** The material was written for workers that run commands and grade their findings. */
const introduction =
  '\n次の資料は、今回の担当が確かめる項目です。差分と、それが直接影響する既存の動作に、項目を一つずつ当てはめます。使うのは確かめる内容だけです。コマンドの実行、ほかの担当への引き継ぎ、重要度、出力の形式についての記述は使わず、この工程の指示と返答の形式に従います。例は説明用で、対象のコードの事実ではありません。\n';

/** The original text of every assigned viewpoint. Only works inside the repository, unlike the built program. */
export function readReferences(): Record<string, string> {
  const directory = new URL('../../../../assets/review/review-execution/references/', import.meta.url);
  const read = (id: string): string => readFileSync(new URL(`${id}.md`, directory), 'utf8').trim();
  const ids = [code, documents].flatMap((assignment) => Object.values(assignment).flat());
  return Object.fromEntries(ids.map((id) => [id, read(id)]));
}

let loaded: Record<string, string> | undefined;

function references(): Record<string, string> {
  loaded ??=
    typeof SACTY_VIEWPOINTS === 'undefined'
      ? readReferences()
      : (JSON.parse(SACTY_VIEWPOINTS) as Record<string, string>);
  return loaded;
}

/** What the session of one lens checks in the review of a published version. Empty for all other work. */
export function viewpoints({ input }: Request): string {
  const { lens, patch = '', pull_review: review } = input;
  if (review === undefined || !validLens(lens)) return '';
  const names = patchFiles(patch);
  const written = names.length > 0 && names.every((name) => documentName.test(name));
  const texts = references();
  return introduction + (written ? documents : code)[lens].map((id) => `\n${texts[id]}\n`).join('');
}
