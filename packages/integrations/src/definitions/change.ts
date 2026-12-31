import { isUtf8 } from 'node:buffer';

import { definitionFileError } from '@sacty/config/definition';
import type { DefinitionContents } from '@sacty/config/definition';
import { definitionFiles } from '@sacty/contracts/project';
import type { ProjectFault } from '@sacty/contracts/project';
import type { DefinitionFile, DefinitionTexts, ProjectEdit } from '@sacty/contracts/project-edit';
import type { Files } from '@sacty/contracts/worktree';
import { compact } from '@sacty/domain/input/fields';
import { compare, createFile, diffFor } from '@sacty/system/worktree';

// What an edit does to the two files. Nothing here reads or writes Git.

const fileNames = Object.keys(definitionFiles) as DefinitionFile[];
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** Every title starts like this, so that a commit of somebody else on the branch is noticed. */
export const titleStart = 'chore: プロジェクトの設定を';

/** Follows from the edit alone, because a retry has to find the pull request without its base. */
export function titleOf({ restore }: Pick<ProjectEdit, 'restore'>): string {
  return restore === undefined ? `${titleStart}変更` : `${titleStart} ${restore.slice(0, 12)} の版に戻す`;
}

/** The effects are left out, because they can name repositories that the readers of this one must not know. */
export function bodyOf({ reason }: ProjectEdit, files: readonly DefinitionFile[], base: string): string {
  const names = files.map((file) => `\`${definitionFiles[file]}\``).join(' と ');
  return [
    reason,
    `対象は ${names}。基準版は \`${base}\`。`,
    'マージすると、その後の新しい依頼に適用されます。受付済みの依頼は、受付時の設定を使い続けます。',
  ].join('\n\n');
}

/** The files after an edit. An earlier version replaces both, so a file that it lacks is removed. */
export function applyEdit(
  { files = {} }: ProjectEdit,
  before: DefinitionContents,
  restored?: DefinitionContents,
): DefinitionContents {
  if (restored !== undefined) return restored;
  const { project, repositories } = files;
  return {
    project: project === undefined ? before.project : Buffer.from(project),
    repositories: repositories === undefined ? before.repositories : Buffer.from(repositories),
  };
}

export function changedFiles(before: DefinitionContents, after: DefinitionContents): DefinitionFile[] {
  return fileNames.filter((file) => {
    const [old, written] = [before[file], after[file]];
    if (old === undefined || written === undefined) return old !== written;
    return Buffer.compare(old, written) !== 0;
  });
}

/**
 * Why a changed file cannot be compared or is no definition at all. An error in
 * the file that stays as it is does not count, or nobody could correct two of them.
 */
export function findUnreadable(
  { restore }: ProjectEdit,
  before: DefinitionContents,
  after: DefinitionContents,
): ProjectFault | undefined {
  for (const file of changedFiles(before, after)) {
    const name = definitionFiles[file];
    const [old, written] = [before[file], after[file]];
    if (old !== undefined && !isText(old)) {
      return invalid(
        `今の ${name} は UTF-8 のテキストではないため、差分を作れません。プロジェクトの編集者が、登録した Git で直接直してください`,
      );
    }
    if (written === undefined) continue;
    const reason = isText(written) ? definitionFileError(file, written) : 'UTF-8 のテキストではありません';
    if (reason === undefined) continue;
    return invalid(
      restore === undefined
        ? `変更後の ${name}: ${reason}。入力を直して、もう一度確認してください`
        : `復元する版の ${name}: ${reason}。別の版を選ぶか、今の設定を編集してください`,
    );
  }
  return undefined;
}

/** A patch for Git that is proven to lead from one version to the other. */
export async function diffOf(
  before: DefinitionContents,
  after: DefinitionContents,
  signal?: AbortSignal,
): Promise<string> {
  const [old, written] = [toFiles(before), toFiles(after)];
  return (await diffFor(old, compare(old, written), { signal })).patch;
}

/** The exact texts. Bytes that are no text become visible as such, and the definition has an error then. */
export function textsOf({ project, repositories }: DefinitionContents): DefinitionTexts {
  const decode = (data: Uint8Array | undefined) => (data === undefined ? undefined : decoder.decode(data));
  return compact<DefinitionTexts>({ project: decode(project), repositories: decode(repositories) });
}

function isText(data: Uint8Array): boolean {
  return isUtf8(data) && !data.includes(0);
}

function toFiles(contents: DefinitionContents): Files {
  const files: Files = {};
  for (const file of fileNames) {
    const data = contents[file];
    if (data !== undefined) files[definitionFiles[file]] = createFile(data);
  }
  return files;
}

function invalid(message: string): ProjectFault {
  return { code: 'invalid', message };
}
