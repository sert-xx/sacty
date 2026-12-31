import { checkInput } from '@sacty/application/errors';
import { draftFromExport, draftRegistration } from '@sacty/config/project-export';
import type { ExportDraft, RegistrationDraft } from '@sacty/config/project-export';

import { type CommandContext, formatJson } from './command.js';
import { invalid } from './extra/arguments.js';
import { terminalText } from './extra/output.js';
import { CommandOptions, stated } from './options.js';

/** Only what this command may touch. It has no service, so it can neither store nor send anything. */
type ConvertContext = Pick<CommandContext, 'json' | 'read' | 'write'>;

export const convert = {
  usage: [
    'convert-v1 [-name 登録名 -url 登録するGit] < エクスポート.json',
    'v1.31.0 の画面でエクスポートしたプロジェクトを標準入力で受け取り、v2 の設定案と、人が決めることを表示します。',
    '保存、登録、Git への接続はしません。遠隔の接続先を指定していても、ファイルの内容は送りません。',
    '案は、人が内容を決めてから使います。ほかの人も使う Git では、直接 push せず、PR で承認を受けてください。',
    '-name と -url を付けると、登録ファイルに加える行も表示します。',
    'コマンド名の前に -json を付けると、同じ案を JSON で表示します。',
  ].join('\n'),
  async run(args: readonly string[], { json, read, write }: ConvertContext): Promise<void> {
    const options = new CommandOptions();
    const names = options.list('name');
    const urls = options.list('url');
    options.parse(args);
    const name = stated('name', names.value);
    const url = stated('url', urls.value);
    if ((name === undefined) !== (url === undefined)) {
      throw invalid('-name と -url は一緒に指定してください。登録に加える行を作るには両方が必要です');
    }
    const registration =
      name === undefined || url === undefined ? undefined : checkInput(() => draftRegistration(name, url));

    const text = await read();
    const draft = checkInput(() => draftFromExport(text));
    if (json) write(formatJson({ ...draft, ...(registration !== undefined && { registration }) }));
    else write(terminalText(`${describe(draft, registration).join('\n')}\n`));
  },
};

/** What a person has to decide comes first, because the files alone look finished. */
function describe(draft: ExportDraft, registration: RegistrationDraft | undefined): string[] {
  const { files, notes, open, repositories } = draft;
  const decisions = open.map(({ blocks, message }) => `${blocks ? '【先に決める】' : ''}${message}`);
  return [
    'v1.31.0 でエクスポートしたプロジェクトから、v2 の設定案を作りました。保存も登録もしていません。',
    ...section(`決めること（${open.length} 件）`, numbered(decisions)),
    ...section('注意', notes.map(item)),
    ...section('移していない項目（中身は表示しません）', omittedLines(draft).map(item)),
    '',
    '# sacty.project.yaml',
    files.project?.trimEnd() ??
      '# 【先に決める】の項目が決まるまで出しません。次のファイルだけを置いても、作業対象は使われません。',
    '',
    '# repositories.yaml',
    files.repositories.trimEnd(),
    ...(registration === undefined
      ? []
      : section('# 登録ファイルの projects の下に加える行', [`  ${registration.line}`])),
    ...section('運用者の許可が必要な Git（登録する Git も必要です）', repositories.map(item)),
    ...section(
      '次の操作',
      numbered([
        decisionStep(draft),
        'その後に、2 つのファイルを登録する Git の直下に加える。ほかの人も使う Git では、直接 push せず、PR で承認を受けてから既定ブランチに取り込む',
        registration === undefined
          ? '-name と -url を付けてもう一度実行し、表示された行を v2 の登録ファイルに加える'
          : '同じ登録名がないことを確かめ、表示された行を v2 の登録ファイルに加える',
        '運用者が運用設定の git_access.repositories で許可し、v2 を再起動する',
        `projects ${registration?.name ?? '登録名'} で、規約、作業対象、注意を確かめてから依頼する`,
      ]),
    ),
    'v1.31.0 の設定ファイルには書き加えないでください。v2 の登録ファイルは SACTY_CONFIG で分けられます。',
  ];
}

/** Names only what this draft shows. */
function decisionStep({ files, open }: ExportDraft): string {
  if (files.project === undefined) {
    return '「決めること」を人が決める。sacty.project.yaml は、自分で書くか、v1.31.0 の画面で直してエクスポートし直す';
  }
  // The notes are never empty here, and one of them can keep development from starting.
  return open.length > 0
    ? '「決めること」を人が決め、「注意」も確かめて、案に反映する'
    : '「注意」に沿って、案の内容を人が確かめる';
}

function omittedLines({ omitted: { composes, deployment_watch: watch, tickets } }: ExportDraft): string[] {
  return [
    ...(tickets > 0 ? [`チケットの取り込み先 ${tickets} 件`] : []),
    ...(composes > 0 ? [`共用の Compose ${composes} 件`] : []),
    ...(watch ? ['マージ後の監視の設定'] : []),
  ];
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : ['', title, ...lines];
}

function numbered(lines: readonly string[]): string[] {
  return lines.map((line, index) => `${index + 1}. ${line}`);
}

function item(text: string): string {
  return `- ${text}`;
}
