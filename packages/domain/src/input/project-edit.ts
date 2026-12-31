import { definitionFiles } from '@sacty/contracts/project';
import type { DefinitionFile, DefinitionTexts, ProjectEdit } from '@sacty/contracts/project-edit';

import { byteLength } from '../job/limits.js';
import { shape, text } from '../policy/shape.js';
import { short } from '../policy/text.js';
import { holdsCredential } from '../project/credential.js';
import { compact, confirmed } from './fields.js';

const isTexts = shape<DefinitionTexts>({}, { project: text, repositories: text });
const isProjectEdit = shape<ProjectEdit>(
  { base: text, reason: text },
  { files: isTexts, restore: text, preview: text },
);

const digestPattern = /^[0-9a-f]{64}$/;
const commitPattern = /^[0-9a-f]{40}$/;
/** The limit of one file, in bytes. */
const maxFile = 48 * 1024;

/**
 * Checks the form of a change. Whether the texts are a usable definition is
 * decided where they are read. The texts are kept exactly, and no error quotes them.
 */
export function validateProjectEdit(value: unknown): ProjectEdit {
  if (!isProjectEdit(value)) throw new Error('プロジェクト設定の変更の項目と値の形式を確認してください');
  const { base, restore = '' } = value;
  if (!digestPattern.test(base)) {
    throw new Error('変更の元にした設定の版を、設定と一緒に表示された値で指定してください');
  }
  const files = compact<DefinitionTexts>({ ...value.files });
  const names = Object.keys(files) as DefinitionFile[];
  if ((names.length === 0) === (restore === '')) {
    throw new Error('変更後のファイルか、復元する版の一方だけを指定してください');
  }
  if (restore !== '' && !commitPattern.test(restore)) {
    throw new Error('復元する版は、設定の履歴に表示されたコミットで指定してください');
  }
  for (const name of names) checkText(name, files[name] ?? '');
  const reason = value.reason.trim();
  if (!short(reason, 240)) throw new Error('変更の理由を240文字以内の1行で記入してください');
  if (holdsCredential(reason)) {
    throw new Error('変更の理由に認証情報と見られる値があります。理由は Git に載るため、値を消してください');
  }
  return compact<ProjectEdit>({
    base,
    files: names.length === 0 ? undefined : files,
    restore: restore || undefined,
    reason,
    preview: confirmed(value.preview),
  });
}

function checkText(name: DefinitionFile, content: string): void {
  const file = definitionFiles[name];
  const readable = content.isWellFormed() && !content.includes('\0') && content.trim() !== '';
  if (!readable || byteLength(content) > maxFile) {
    throw new Error(`変更後の ${file} は、48 KiB 以内の空でないテキストにしてください`);
  }
  if (holdsCredential(content)) {
    throw new Error(
      `変更後の ${file} に認証情報と見られる値があります。Git には書かず、運用者が運用設定で指定してください`,
    );
  }
}
