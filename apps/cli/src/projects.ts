import type { Settings } from '@sacty/application/ports';
import { namePattern } from '@sacty/contracts/config';
import type { RegisteredProject } from '@sacty/contracts/task';

import type { Command, CommandContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { printJson, printLines } from './extra/output.js';
import { CommandOptions } from './options.js';
import { guidanceLines } from './show/guidance.js';
import { listLines, previewLines, type ProjectRow, summarizePreview } from './show/project.js';

const forbidden =
  '登録した Git の利用が許可されていません。運用者が運用設定の git_access.repositories に URL を追加し、再起動してください';

/** Looks at projects before a request. It needs no login of an AI and starts no work. */
export const projects: Command = {
  usage: [
    'projects',
    'projects NAME [-context]',
    '名前を省くと、選べるプロジェクトと使えない登録を表示します。Git には接続しません。',
    '名前を付けると、今の定義、作業対象、規約を Git から読み、create の -preview に渡す確認値を表示します。',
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
      const rows = await listProjects(context);
      if (context.json) printJson(context, rows);
      else printLines(context, listLines(rows));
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
    if (context.json) printJson(context, summarizePreview(preview));
    else printLines(context, previewLines(name, preview));
  },
};

async function listProjects({ catalog, service, signal }: CommandContext): Promise<ProjectRow[]> {
  const { projects: others, registered = {} } =
    catalog === undefined ? describeSettings(await service.current(signal)) : await catalog(signal);
  const rows: ProjectRow[] = [
    ...Object.entries(registered).map(([name, project]) => ({ name, registered: true, ...project })),
    ...Object.keys(others).map((name) => ({ name, registered: false })),
  ];
  return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Takes over the names and URLs only, because the settings also hold paths and references to secrets. */
function describeSettings({ config, git }: Settings): {
  projects: Readonly<Record<string, unknown>>;
  registered: Record<string, RegisteredProject>;
} {
  const { projects: others, registration_faults: faults = {}, registrations = {} } = config;
  const registered: [string, RegisteredProject][] = [
    ...Object.entries(registrations).map(([name, url]): [string, RegisteredProject] => {
      const denied = git?.permission(url, url) === 'denied';
      return [name, denied ? { url, fault: { code: 'forbidden', message: forbidden } } : { url }];
    }),
    ...Object.entries(faults).map(([name, fault]): [string, RegisteredProject] => [name, { fault }]),
  ];
  return { projects: others, registered: Object.fromEntries(registered) };
}
