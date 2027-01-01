import { describeFailure } from '@sacty/application/errors';
import { namePattern } from '@sacty/contracts/config';
import type { Check } from '@sacty/contracts/job';
import { type HistoryEvent, State, type Task } from '@sacty/contracts/task';
import { completeSelection, knownSelection } from '@sacty/domain/job';
import { publishesItself } from '@sacty/domain/task';

import type { Command } from './command.js';
import { invalid, splitTask } from './extra/arguments.js';
import { printJson, printLines, row, terminalText } from './extra/output.js';
import { CommandOptions, stated } from './options.js';
import { comparisonLines } from './show/comparison.js';
import { baselineRecord, creatorName, localTime, operatorName, taskStatus } from './show/labels.js';
import { updatesPull } from './show/pull.js';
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
        : [task.id, listedStatus(task), task.stage, creatorName(task), task.input.title.replace(/\s+/g, ' ')],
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
    printLines(context, events.map(eventLine));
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
      ...(checks.length === 0 ? unverifiedLines(task) : []),
      ...comparisons.flatMap((comparison) => comparisonLines(comparison, true)),
      ...checks.flatMap((check, i) => checkLines(check, i + 1)),
    ]);
  },
};

export const diff = patchCommand('diff', false);
/** Only what is confirmed against its evidence can be delivered. */
export const patch = patchCommand('patch', true);

export const survey: Command = {
  usage: [
    'survey PROJECT [-target NAME] [-backend NAME]',
    '-target は、プロジェクトの repositories.yaml に書かれた作業対象の名前です。projects PROJECT で確認できます。',
    '作業対象が 1 件なら省略できます。運用設定で定義したプロジェクトには指定できません。',
    '-backend には、依頼で指定するものと同じ実行先を指定します。使える作業環境は実行先ごとに違います。',
    '省略すると、依頼で省略したときと同じ実行先で調べます。調べた実行先は、結果の backend に出ます。',
  ].join('\n'),
  async run(args, context) {
    const [project = '', ...rest] = args;
    if (!namePattern.test(project)) throw invalid('調査対象のプロジェクト名を指定してください');
    const options = new CommandOptions();
    const targets = options.list('target');
    const backends = options.list('backend');
    options.parse(rest);
    const target = stated('target', targets.value);
    const backend = stated('backend', backends.value);
    const report = await context.service.survey(project, context.signal, target, backend);
    // The report does not name the target. Without one, the output stays as it is.
    printJson(context, { target, ...report });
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

/** In a list, `ready` alone would read like a wait for an approval here, even if that belongs to GitHub. */
function listedStatus(task: Task): string {
  const status = taskStatus(task);
  if (task.pr_first !== true || status !== State.ready) return status;
  const step = updatesPull(task) ? '更新' : '作成';
  return `${status}（${publishesItself(task) ? `PR の${step}待ち` : `PR を${step}できず`}）`;
}

/**
 * The operator always has a cell of its own before the detail, and later lines
 * are indented. A note or a reply of an agent can therefore name nobody as one.
 */
function eventLine({ revision, at, kind, detail, by }: HistoryEvent): string {
  const text = row(operatorName(by), detail.replace(/\n/g, '\n      '));
  return `r${String(revision).padEnd(4)} ${localTime(at)}  ${kind.padEnd(14)}  ${text}`;
}

/** The checks on the base are no evidence for a change, so they are only pointed to. */
function unverifiedLines(task: Task): string[] {
  const lines = ['この版の検証記録はありません。'];
  if (task.environment?.baseline !== undefined) lines.push(row('変更前の検証', baselineRecord(task)));
  return lines;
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
