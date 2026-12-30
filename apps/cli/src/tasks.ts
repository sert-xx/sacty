import { describeFailure } from '@sacty/application/errors';
import { namePattern } from '@sacty/contracts/config';
import type { Check } from '@sacty/contracts/job';
import { completeSelection, knownSelection } from '@sacty/domain/job';

import type { Command } from './command.js';
import { invalid, splitTask } from './extra/arguments.js';
import { printJson, printLines, row, terminalText } from './extra/output.js';
import { CommandOptions } from './options.js';
import { comparisonLines } from './show/comparison.js';
import { creatorName, taskStatus } from './show/labels.js';
import { table } from './table.js';

const maxTasks = 200;

export const list: Command = {
  usage: 'list',
  async run(args, context) {
    new CommandOptions().parse(args);
    const { service, signal } = context;
    if (context.remote) {
      printJson(context, await service.rows(maxTasks, signal));
      return;
    }
    const tasks = await service.list(maxTasks, signal);
    if (context.json) {
      printJson(context, tasks);
      return;
    }
    const rows = tasks.map((task) =>
      'damaged' in task
        ? [task.id, `${task.state}（破損）`, '-', creatorName(task), task.damaged]
        : [task.id, taskStatus(task), task.stage, creatorName(task), task.input.title.replace(/\s+/g, ' ')],
    );
    printLines(context, rows.length === 0 ? ['依頼はまだありません。'] : table(rows));
  },
};

export const history: Command = {
  usage: 'history ID',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    new CommandOptions().parse(rest);
    const { history: events } = await context.service.detail(id, context.signal);
    if (context.json) {
      printJson(context, events);
      return;
    }
    const lines = events.map(
      ({ revision, at, kind, detail }) =>
        `r${String(revision).padEnd(4)} ${localTime(at)}  ${kind.padEnd(14)}  ${detail}`,
    );
    printLines(context, lines);
  },
};

export const logs: Command = {
  usage: 'logs ID',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    new CommandOptions().parse(rest);
    const { service, signal } = context;
    const task = await service.get(id, signal);
    const { checks = [] } = task;
    if (context.json) {
      printJson(context, checks);
      return;
    }
    const comparisons = await service.comparisons(task, signal);
    printLines(context, [
      ...(checks.length === 0 ? ['この版の検証記録はありません。'] : []),
      ...comparisons.flatMap((comparison) => comparisonLines(comparison, true)),
      ...checks.flatMap((check, i) => checkLines(check, i + 1)),
    ]);
  },
};

export const diff = patchCommand('diff', false);
/** Only what is confirmed against its evidence can be delivered. */
export const patch = patchCommand('patch', true);

export const survey: Command = {
  usage: 'survey PROJECT',
  async run(args, context) {
    const [project = '', ...rest] = args;
    if (!namePattern.test(project) || rest.length > 0) {
      throw invalid('調査対象のプロジェクト名を指定してください');
    }
    printJson(context, await context.service.survey(project, context.signal));
  },
};

export const work: Command = {
  usage: 'work [-drain]',
  async run(args, { service, signal }) {
    const options = new CommandOptions();
    const drain = options.flag('drain');
    options.parse(args);
    try {
      await service.work(drain.value, signal);
    } catch (error) {
      // Being stopped is the regular end of a scheduler.
      if (!signal.aborted || describeFailure(error).kind !== 'timeout') throw error;
    }
  },
};

function patchCommand(name: string, deliver: boolean): Command {
  return {
    usage: `${name} ID`,
    async run(args, context) {
      const [id, rest] = splitTask(args);
      new CommandOptions().parse(rest);
      const text = await context.service.patch(id, deliver, context.signal);
      context.write(context.interactive ? terminalText(text) : text);
    },
  };
}

function checkLines(check: Check, number: number): string[] {
  const { command, exit, output, truncated, test_selection: selection } = check;
  const lines = [row(`検証 ${number}`, `${command.join(' ')}  exit ${exit}`), output];
  if (truncated) lines.push('（出力の一部を省略しました）');
  if (exit !== 0) return lines;
  if (selection !== undefined && knownSelection(selection)) {
    lines.push(row('テストファイル', `合格 ${selection.count}`, `スキップ ${selection.skipped ?? 0}`));
  }
  if (!completeSelection(selection)) {
    lines.push('この出力からテストファイルの一覧は比較できません。');
  }
  return lines;
}

function localTime(at: number): string {
  const date = new Date(at);
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = [date.getMonth() + 1, date.getDate()].map(two).join('/');
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':')}`;
}
