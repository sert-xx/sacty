import { operationLines } from './extra/operations.js';
import { staffingLines } from './extra/staffing.js';
import { sourceLines } from './show/source.js';
import { reviewLines } from './extra/reviews.js';
import type { Config } from '@sacty/contracts/config';

import type { Command, CommandContext } from './command.js';
import { invalid, splitTask } from './extra/arguments.js';
import { printJson, printLines } from './extra/output.js';
import { CommandOptions } from './options.js';
import { scopeLines } from './show/approval.js';
import { costLines } from './show/costs.js';
import { detailLines, undecidedLines } from './show/detail.js';
import { changeLines, taskGuidanceLines } from './show/guidance.js';
import { methodLines, pullLines } from './show/pull.js';
import { pullReviewLines } from './show/pull-review.js';

export const show: Command = {
  usage: [
    'show ID',
    'show ID -costs',
    'show ID -context [-compare]',
    '-costs は、試行ごとの担当、結果、使用量、標準 API の単価で換算した額と、その根拠です。遠隔でも同じ表示です。',
  ].join('\n'),
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new CommandOptions();
    const guidance = options.flag('context');
    const compare = options.flag('compare');
    const costs = options.flag('costs');
    options.parse(rest);
    const { service, signal } = context;
    if (costs.value) {
      if (guidance.value || compare.value) throw invalid('-costs は show ID -costs の形で指定してください');
      const detail = await service.detail(id, signal);
      if (context.json) printJson(context, { cost: detail.cost, attempts: detail.task.attempts });
      else printLines(context, costLines(detail));
      return;
    }
    if (compare.value) {
      if (!guidance.value) throw invalid('-compare は show ID -context -compare の形で指定してください');
      const changes = await service.decisionChanges(id, signal);
      if (context.json) printJson(context, changes);
      else printLines(context, changeLines(changes));
      return;
    }
    if (guidance.value) {
      const material = await service.snapshotContext(id, signal);
      if (context.json) printJson(context, material);
      else printLines(context, taskGuidanceLines(id, material));
      return;
    }
    const detail = await service.detail(id, signal);
    const group = detail.coordination;
    const groupLines = [
      ...operationLines(detail.task.operation),
      ...staffingLines(detail.staffing),
      ...(detail.task.member ? ['全体の依頼 ' + detail.task.member.parent] : []),
      ...(group
        ? [
            '適用順 ' + group.order.join(' → '),
            ...group.targets.map((t) =>
              [
                t.target,
                t.role,
                t.state,
                t.status,
                t.id,
                t.base,
                t.agent,
                t.environment,
                t.image,
                t.after?.length ? '先行 ' + t.after.join(',') : undefined,
                t.url,
              ]
                .filter(Boolean)
                .join(' '),
            ),
            ...group.tests.map((t) => t.name + ' ' + (t.required ? '必須' : '任意') + ' ' + t.status),
            ...group.blockers,
            ...(group.next ? ['次の対象 ' + group.next] : []),
          ]
        : []),
    ];
    if (!context.json && !context.remote) {
      printLines(context, [
        ...detailLines(detail, await currentConfig(context)),
        ...groupLines,
        ...reviewLines(detail.task),
        ...sourceLines(detail),
      ]);
      return;
    }
    printJson(context, detail);
    if (context.json) return;
    const notes = [
      ...groupLines,
      ...undecidedLines(detail.task),
      ...methodLines(detail.task),
      ...scopeLines(detail, '範囲は JSON の task.source_paths'),
      ...pullLines(detail),
      ...pullReviewLines(detail),
      ...reviewLines(detail.task),
      ...sourceLines(detail),
    ];
    if (notes.length > 0) printLines({ ...context, write: context.remark }, notes);
  },
};

/** The settings only add suggestions. A stored task stays readable without them. */
async function currentConfig({ service, signal }: CommandContext): Promise<Config | undefined> {
  try {
    return (await service.current(signal)).config;
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}
