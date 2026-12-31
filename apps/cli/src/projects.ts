import type { Settings } from '@sacty/application/ports';
import { namePattern } from '@sacty/contracts/config';
import type { Catalog, RegisteredProject } from '@sacty/contracts/task';
import { recipientsOf } from '@sacty/domain/recipients';

import type { Command, CommandContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { printJson, printLines } from './extra/output.js';
import { CommandOptions } from './options.js';
import { draftTargets } from './show/drafts.js';
import { guidanceLines } from './show/guidance.js';
import { type Drafting, listLines, previewLines, type ProjectRow, summarizePreview } from './show/project.js';
import { recipientLines } from './show/recipients.js';

/** What a list needs, from the settings of this machine or from a service. */
type Known = Pick<Catalog, 'recipients' | 'registered'> & { projects: Readonly<Record<string, Drafting>> };

const forbidden =
  '登録した Git の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください';

/** Looks at projects before a request. It needs no login of an AI and starts no work. */
export const projects: Command = {
  usage: [
    'projects',
    'projects NAME [-context]',
    '名前を省くと、選べるプロジェクトと使えない登録を表示します。Git には接続しません。',
    '名前を付けると、今の定義、作業対象、規約を Git から読み、create の -preview に渡す確認値を表示します。',
    'サービス側のローカル Git から読む作業対象には「取得元」を表示します。フォルダーの場所は表示しません。',
    'どちらも最後に、新しい依頼を受け取る AI の送信先を表示します。',
    '確認値は、定義と規約のほか、コードを読む場所、ドラフト PR の自動作成、AI の送信先の表示も含みます。',
    '-json では、名前を付けた時の recipients が送信先です。名前なしの一覧には含まないので、check か catalog で確認します。',
    '-context は、採用と除外を含む規約の内訳です。規約の本文は、共通の引数 -json も付けた時だけ表示します。',
  ].join('\n'),
  async run(args, context) {
    const [first = ''] = args;
    const name = first.startsWith('-') ? '' : first;
    const options = new CommandOptions();
    const guidance = options.flag('context');
    options.parse(name === '' ? args : args.slice(1));
    if (name === '') {
      if (guidance.value) throw invalid('-context は projects NAME -context の形で指定してください');
      const known = await readKnown(context);
      const rows = listProjects(known);
      if (context.json) printJson(context, rows);
      else printLines(context, [...listLines(rows), ...recipientLines(known.recipients)]);
      return;
    }
    if (!namePattern.test(name)) throw invalid('プロジェクト名を確認してください。一覧は projects です');

    const { service, signal } = context;
    if (guidance.value) {
      // The guidance of a registered project has the name of that project.
      const material = await service.projectContext(name, name, signal);
      if (context.json) printJson(context, material);
      else printLines(context, guidanceLines(material, '新しい依頼で使う規約'));
      return;
    }
    const preview = await service.previewProject(name, signal);
    if (context.json) {
      printJson(context, summarizePreview(preview));
      return;
    }
    // Beside the suggested request, because that is where a person decides to send it. The digest covers both.
    printLines(context, [...previewLines(name, preview), ...recipientLines(preview.recipients)]);
  },
};

async function readKnown({ catalog, service, signal }: CommandContext): Promise<Known> {
  return catalog === undefined ? describeSettings(await service.current(signal)) : catalog(signal);
}

function listProjects({ projects: others, registered = {} }: Known): ProjectRow[] {
  const rows: ProjectRow[] = [
    ...Object.entries(registered).map(([name, project]) => ({ name, registered: true, ...project })),
    ...Object.entries(others).map(([name, { github, pr_first }]) => ({
      name,
      registered: false,
      ...(pr_first && { github, pr_first }),
    })),
  ];
  return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * Takes over the names, the URLs, the repositories that receive drafts and the kinds
 * of the AI connections only, because the settings also hold paths and references to
 * secrets.
 */
function describeSettings({ config, git }: Settings): Known {
  const { projects, registration_faults: faults = {}, registrations = {} } = config;
  const drafts = draftTargets(config);
  const others = Object.keys(projects).map((name): [string, Drafting] => {
    const github = drafts.get(name);
    return [name, github === undefined ? {} : { github, pr_first: true }];
  });
  const registered: [string, RegisteredProject][] = [
    ...Object.entries(registrations).map(([name, url]): [string, RegisteredProject] => {
      const denied = git?.permission(url, url) === 'denied';
      return [name, denied ? { url, fault: { code: 'forbidden', message: forbidden } } : { url }];
    }),
    ...Object.entries(faults).map(([name, fault]): [string, RegisteredProject] => [name, { fault }]),
  ];
  return {
    projects: Object.fromEntries(others),
    registered: Object.fromEntries(registered),
    recipients: recipientsOf(config),
  };
}
