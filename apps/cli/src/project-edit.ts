import { ApplicationError, checkInput, describeFailure } from '@sacty/application/errors';
import { draftRestoration, draftSheet, maxSheet, readSheet } from '@sacty/config/project-sheet';
import { namePattern } from '@sacty/contracts/config';
import type { DefinitionCommit, ProjectEditResult } from '@sacty/contracts/project-edit';

import type { Command, CommandContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { printJson, printLines, terminalText } from './extra/output.js';
import { CommandOptions, stated } from './options.js';
import { changeLines, proposalLines, settingsLines } from './show/project-edit.js';

/**
 * Shows and changes the definition of a registered project. The texts only pass
 * through the standard input and output, so no file is ever opened here.
 */
export const projectEdit: Command = {
  usage: [
    'project-edit NAME',
    'project-edit NAME -draft [-restore コミット] > 控え.yaml',
    'project-edit NAME -check < 控え.yaml',
    'project-edit NAME -preview 確認値 < 控え.yaml',
    '名前だけなら、登録した Git にある今の設定、変更の履歴、提案済みの PR を表示します。',
    '-draft は、編集する控えを書き出します。-restore を付けると、履歴の版に戻す控えになります。',
    '-check は、控えの内容と今の設定の差分、影響、確認値を表示します。Git には何も書きません。',
    '-preview は、確認した内容だけをドラフト PR にします。応答が途切れたら、同じコマンドをもう一度実行します。',
    '控えに認証情報と見られる値があれば、送信せずに断ります。-json は、控えのほかの表示に使えます。',
  ].join('\n'),
  async run(args, context) {
    const [name = '', ...rest] = args;
    if (!namePattern.test(name)) throw invalid('プロジェクト名を指定してください。一覧は projects です');
    const options = new CommandOptions();
    const draft = options.flag('draft');
    const restores = options.list('restore');
    const check = options.flag('check');
    const previews = options.list('preview');
    options.parse(rest);
    const restore = stated('restore', restores.value);
    const preview = stated('preview', previews.value);
    if ([draft.value, check.value, preview !== undefined].filter(Boolean).length > 1) {
      throw invalid('-draft、-check、-preview は、どれか 1 つだけを指定してください');
    }
    if (restore !== undefined && !draft.value) {
      throw invalid('-restore は -draft と一緒に指定し、できた控えを -check で確認してください');
    }

    if (draft.value) await writeDraft(name, restore, context);
    else if (check.value || preview !== undefined) await submit(name, preview, context);
    else await show(name, context);
  },
};

async function show(name: string, context: CommandContext): Promise<void> {
  const settings = await context.service.projectSettings(name, context.signal);
  if (context.json) printJson(context, settings);
  else printLines(context, settingsLines(name, settings));
}

async function writeDraft(
  name: string,
  restore: string | undefined,
  { interactive, service, signal, write }: CommandContext,
): Promise<void> {
  const settings = await service.projectSettings(name, signal);
  const sheet =
    restore === undefined
      ? draftSheet(name, settings)
      : draftRestoration(name, settings, findCommit(settings.history, restore));
  write(interactive ? terminalText(sheet) : sheet);
}

/** The history shows short commits, but only a complete one is unambiguous later. */
function findCommit(history: readonly DefinitionCommit[], written: string): string {
  const found = /^[0-9a-f]{7,40}$/.test(written)
    ? history.filter(({ commit }) => commit.startsWith(written))
    : [];
  if (found.length !== 1) {
    throw invalid('-restore には、project-edit 名前 の「変更の履歴」に表示されたコミットを指定してください');
  }
  return found[0].commit;
}

/** Without a preview, the change is only checked. */
async function submit(name: string, preview: string | undefined, context: CommandContext): Promise<void> {
  const { creator, json, read, service, signal } = context;
  const sheet = await read(maxSheet);
  if (sheet.trim() === '') {
    throw invalid('控えを標準入力から渡してください。控えは project-edit 名前 -draft で書き出せます');
  }
  const edit = checkInput(() => readSheet(sheet, preview));
  let result: ProjectEditResult;
  try {
    result = await service.editProject(name, edit, creator, signal);
  } catch (error) {
    throw signal.aborted ? error : advise(error, name, preview !== undefined);
  }
  if (json) printJson(context, result);
  else if (result.change !== undefined) printLines(context, changeLines(name, result.change));
  else printLines(context, proposalLines(result.proposal));
}

/** Adds the next step that keeps the sheet and never leads to a second pull request. */
function advise(error: unknown, name: string, sending: boolean): unknown {
  const { kind, message } = describeFailure(error);
  if (kind === 'conflict') {
    const step = sending
      ? `今回は PR を作っていません。控えはそのままにして、project-edit ${name} -check で確認し直してください`
      : `今の控えは残し、project-edit ${name} -draft で新しい控えを別のファイルに書き出して、変更を写してください。base だけを書き換えると、ほかの人の変更を消すことがあります`;
    return new ApplicationError('conflict', `${message}\n${step}`, { cause: error });
  }
  if (!sending || kind === 'invalid' || kind === 'not_found') return error;
  return new ApplicationError(
    'external',
    `${message}\nPR ができているかは、まだ分かりません。控えと確認値を変えずに、同じコマンドをもう一度実行してください。PR があれば、増やさずにその状態を表示します`,
    { cause: error },
  );
}
