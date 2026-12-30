import { checkInput } from '@sacty/application/errors';
import { newId } from '@sacty/contracts/digest';
import type { Lens } from '@sacty/contracts/policy';
import { type NewInput, TaskMode } from '@sacty/contracts/task';
import { validateLenses } from '@sacty/domain/policy';

import type { Command, CommandContext } from './command.js';
import { invalid } from './extra/arguments.js';
import { creatorLabel, printTask, row } from './extra/output.js';
import { CommandOptions } from './options.js';

export const create: Command = {
  usage: [
    'create -project NAME -title TITLE [-criterion TEXT ...] [-body TEXT|-]',
    'create -project NAME -issue N',
    '  [-mode ask|research|epic|research-epic|page|inspect|plan|quick|auto] [-from ID@版 ...]',
    '  [-context NAME] [-backend NAME] [-environment NAME] [-path PATH ...]',
    '  [-lenses acceptance,scope,maintenance] [-key KEY]',
  ].join('\n'),
  run: (args, context) => submit(args, context),
};

export const prepare: Command = {
  usage: 'prepare -project NAME [-environment NAME] [-backend NAME] [-context NAME] [-key KEY]',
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
  const issue = options.integer('issue');
  const guidance = options.text('context');
  const environment = options.text('environment');
  const backend = options.text('backend');
  const criteria = options.list('criterion');
  const paths = options.list('path');
  const lenses = options.text('lenses');
  const key = options.text('key');
  options.parse(args);
  if (issue.value < 0) throw invalid('-issue には GitHub Issue の番号を指定してください');

  const input: NewInput = {
    project: project.value || (await onlyProject(context)),
    title: title.value || undefined,
    mode: mode.value === '' ? undefined : selectMode(mode.value),
    from: given(from.value),
    issue: issue.value || undefined,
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
  await printTask(context, task, task.created_by ? [row('作成者', creatorLabel(task.created_by))] : []);
}

/** With a single project there is nothing to choose. */
async function onlyProject({ remote, service, signal }: CommandContext): Promise<string> {
  const projects = remote ? {} : (await service.current(signal)).config.projects;
  const [name, ...others] = Object.keys(projects);
  if (name === undefined || others.length > 0) {
    throw invalid('-project で対象のプロジェクトを指定してください');
  }
  return name;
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
