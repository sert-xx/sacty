import { checkInput } from '@sacty/application/errors';
import type { Config } from '@sacty/contracts/config';
import { newId } from '@sacty/contracts/digest';
import type { Lens } from '@sacty/contracts/policy';
import { type NewInput, TaskMode } from '@sacty/contracts/task';
import { parseIssueUrl } from '@sacty/domain/input';
import { validateLenses } from '@sacty/domain/policy';

import type { Command, CommandContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { creatorLabel, printTask, row } from './extra/output.js';
import { CommandOptions, stated } from './options.js';
import { definitionLines } from './show/labels.js';
import { methodLines } from './show/pull.js';

export const create: Command = {
  usage: [
    'create -project NAME -title TITLE [-criterion TEXT ...] [-body TEXT|-]',
    'create -project NAME -issue N|URL',
    '  [-target NAME] [-preview 確認値]',
    '  [-mode ask|research|epic|research-epic|page|inspect|plan|quick|auto] [-from ID@版 ...]',
    '  [-context NAME] [-backend NAME] [-environment NAME] [-path PATH ...]',
    '  [-lenses acceptance,scope,maintenance] [-key KEY]',
    'Git 登録の相談（ask）に届いた提案は、develop で作業条件を決めてから同じ ID で承認できます。最初から開発なら -mode plan も選べます。',
    '-target は、プロジェクトの repositories.yaml に書かれた作業対象の名前です。',
    '-preview を付けると、確認した後にプロジェクトの内容か AI の送信先が変わっていた場合は受け付けません。',
    'ただし、接続方式が同じまま base_url、region、認証の参照などを変えても検出せず、受け付けて新しい接続先へ送ります。',
    '受付済みの依頼は、使った接続先の設定が変わると保留になります。',
    'どちらの値も projects NAME で確認できます。断られた依頼は保存されないので、直して送り直せます。',
    'GitHub のリポジトリを対象にした開発では、検証と内部の判断を通過すると、差分の承認を待たずにドラフト PR を作ります。',
    '作成先は、送る前に projects（登録したプロジェクトは projects NAME）で確認できます。',
  ].join('\n'),
  run: (args, context) => submit(args, context),
};

export const prepare: Command = {
  usage: [
    'prepare -project NAME [-target NAME] [-preview 確認値]',
    '  [-environment NAME] [-backend NAME] [-context NAME] [-key KEY]',
  ].join('\n'),
  run: (args, context) => submit(args, context, { mode: TaskMode.prepare, title: '実装前の作業環境を確認' }),
};

export function selectMode(name: string): TaskMode {
  const mode = Object.values(TaskMode).find((known) => known === name);
  if (mode === undefined) {
    throw invalid(
      '-mode には ask、research、epic、research-epic、page、inspect、plan、quick、auto のいずれかを指定してください',
    );
  }
  return mode;
}

async function submit(
  args: readonly string[],
  context: CommandContext,
  fixed: Partial<NewInput> = {},
): Promise<void> {
  const options = new CommandOptions();
  const project = options.text('project');
  const title = options.text('title');
  const body = options.text('body');
  const mode = options.text('mode');
  const from = options.list('from');
  const issue = options.list('issue');
  const target = options.list('target');
  const preview = options.list('preview');
  const guidance = options.text('context');
  const environment = options.text('environment');
  const backend = options.text('backend');
  const criteria = options.list('criterion');
  const paths = options.list('path');
  const lenses = options.text('lenses');
  const key = options.text('key');
  options.parse(args);
  const selected = {
    ...selectIssue(issue.value),
    target: stated('target', target.value),
    preview: stated('preview', preview.value),
  };

  const input: NewInput = {
    project: project.value || (await onlyProject(context)),
    title: title.value || undefined,
    mode: mode.value === '' ? undefined : selectMode(mode.value),
    from: given(from.value),
    ...selected,
    context: guidance.value || undefined,
    environment: environment.value || undefined,
    backend: backend.value || undefined,
    criteria: given(criteria.value),
    allowed_paths: given(paths.value),
    lenses: selectLenses(lenses.value),
    // Last, so that nobody types a text for a request that has another mistake.
    request: (body.value === '-' ? await context.read() : body.value) || undefined,
    ...fixed,
  };
  const { service, creator, signal } = context;
  // Without a key of their own, two requests of a person are two tasks.
  const task = await service.create(input, key.value || newId(), creator, signal);
  await printTask(context, task, [
    // What was selected without a question is named at once.
    ...definitionLines(task),
    ...methodLines(task),
    ...(task.created_by ? [row('作成者', creatorLabel(task.created_by))] : []),
  ]);
}

/** With a single project there is nothing to choose. */
async function onlyProject({ remote, service, signal }: CommandContext): Promise<string> {
  const names = remote ? [] : projectNames((await service.current(signal)).config);
  const [name, ...others] = names;
  if (name === undefined || others.length > 0) {
    throw invalid('-project で対象のプロジェクトを指定してください。名前は projects で確認できます');
  }
  return name;
}

/** Counts a name with an error as well, so that the one beside it is never a guess. */
function projectNames({ projects, registrations, registration_faults }: Config): string[] {
  return Object.keys({ ...projects, ...registrations, ...registration_faults });
}

/** The last number wins, like for other options. An address never replaces or loses to another value. */
function selectIssue(values: readonly string[]): Pick<NewInput, 'issue' | 'issue_url'> {
  if (values.some((value) => value.includes('/'))) {
    const issue_url = stated('issue', values);
    checkInput(() => parseIssueUrl(issue_url ?? '', 'syntax'));
    return { issue_url };
  }
  const text = values.at(-1);
  if (text === undefined) return {};
  const issue = /^\+?[0-9]+$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(issue)) {
    throw invalid('-issue には GitHub Issue の番号（整数）か URL を指定してください');
  }
  return { issue: issue || undefined };
}

function selectLenses(text: string): Lens[] | undefined {
  if (text === '') return undefined;
  const lenses: unknown = text.split(',');
  return checkInput(() => {
    validateLenses(lenses);
    return lenses;
  });
}

/** An omitted list and an empty one can mean different things to the service. */
function given(values: string[]): string[] | undefined {
  return values.length === 0 ? undefined : values;
}
