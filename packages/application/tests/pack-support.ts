import type { Material } from '@sacty/contracts/config';
import type { Files } from '@sacty/contracts/worktree';
import { describeFiles, packDigest } from '@sacty/domain/job';
import { createFile } from '@sacty/domain/worktree';

const script = 'skills/audit/scripts/count.mjs';
const program = Buffer.from('console.log(1);\n');

/** One skill with a script beside its instructions. */
export const pack: Files = {
  'skills/audit/SKILL.md': createFile(Buffer.from('# 在庫の照合\n')),
  [script]: createFile(program, true),
};

/** The same content, but nobody can run the script any more. */
export const plainPack: Files = { ...pack, [script]: createFile(program) };

/** The digest of a pack and the guidance that names it. */
export function packed(files: Files): { name: string; material: Material } {
  const name = packDigest(describeFiles(files)) ?? '';
  const audit = { source: 'team/skills/audit', text: '', locked: false, packed: true } as const;
  return { name, material: { rules: [], skills: { audit }, pack: name } };
}
