import { definitionFiles } from '@sacty/contracts/project';
import type {
  DefinitionFile,
  DefinitionTexts,
  ProjectEdit,
  ProjectSettings,
} from '@sacty/contracts/project-edit';
import { validateProjectEdit } from '@sacty/domain/input';
import { stringify } from 'yaml';

import { explicit, fields, text } from './load/decode.js';
import { parseYaml } from './load/yaml.js';

/** Both files at their limit, with the indentation of the sheet. In bytes. */
export const maxSheet = 256 * 1024;

type Sheet = Omit<ProjectEdit, 'preview'>;

const fileNames = Object.keys(definitionFiles) as DefinitionFile[];

// A blank text is refused, because leaving the field out means something else.
const texts = explicit(
  fields<DefinitionTexts>({ project: text, repositories: text }),
  'project',
  'repositories',
);
const sheetFields = fields<Sheet>({ base: text, files: texts, restore: text, reason: text });

/**
 * One YAML document with everything of a change but its confirmation. A person
 * edits it and hands it back, so nobody has to copy the version that it is for.
 */
export function draftSheet(name: string, { digest: base, files, withheld = {} }: ProjectSettings): string {
  const included: DefinitionTexts = {};
  const left: string[] = [];
  for (const file of fileNames) {
    const content = files[file];
    const reason = withheld[file] ?? refusalOf(base, file, content);
    if (reason === undefined) included[file] = content;
    else left.push(`控えに入れていないファイル: ${reason}`);
  }
  if (left.length > 0) {
    left.push(
      '入れていないファイルを書くときは、files の下に 2 文字下げて「repositories: |」のように項目を加え、次の行から 4 文字下げて全文を書きます。',
    );
  }
  const notes = [
    `プロジェクト ${name} の設定を変えるための控えです。変えたい所だけを直してください。`,
    'reason には、変更の理由を 1 行で書きます。Git に載るので、個人の情報や認証情報は書きません。',
    `files の project は ${definitionFiles.project}、repositories は ${definitionFiles.repositories} の全文です。字下げはそろえたままにします。`,
    '変えないファイルは、項目ごと消しても構いません。Git のファイルは消えません。',
    unchangedBase,
    ...left,
  ];
  // Without a value, the first field can be added below it.
  const listed = Object.keys(included).length === 0 ? null : included;
  return write(notes, { base, reason: '', files: listed });
}

/** The same for going back to a commit of the displayed history. */
export function draftRestoration(name: string, { digest: base }: ProjectSettings, restore: string): string {
  const notes = [
    `プロジェクト ${name} の設定を、前の版に戻すための控えです。`,
    'reason には、戻す理由を 1 行で書きます。Git に載るので、個人の情報や認証情報は書きません。',
    `${definitionFiles.project} と ${definitionFiles.repositories} の両方が、その版の内容になります。その版にないファイルは消えます。`,
    unchangedBase,
  ];
  return write(notes, { base, restore, reason: '' });
}

/**
 * Applies the same rules as the service. A sheet with a credential is therefore
 * refused before it can be sent anywhere. No error quotes the sheet.
 */
export function readSheet(sheet: string, preview?: string): ProjectEdit {
  // The rules explain a missing reason better than a missing field.
  return validateProjectEdit({ base: '', reason: '', ...sheetFields(parseYaml(sheet), ''), preview });
}

const unchangedBase = 'base は変えません。どの設定を見て直したかを示します。';

/** Why a file cannot be sent back as it is, so that it does not get in the way of the other one. */
function refusalOf(base: string, file: DefinitionFile, content: string | undefined): string | undefined {
  if (content === undefined) return `${definitionFiles[file]} は、まだ Git にありません`;
  try {
    validateProjectEdit({ base, files: { [file]: content }, reason: '確認' });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : `${definitionFiles[file]} を編集できません`;
  }
}

function write(notes: readonly string[], content: object): string {
  const document = stringify(content, { blockQuote: 'literal', lineWidth: 0, nullStr: '' });
  return `${notes.map(comment).join('\n')}\n${document}`;
}

/** A note can come from a service elsewhere, so none of its lines may become a field. */
function comment(note: string): string {
  return note.replace(/^/gm, '# ');
}
