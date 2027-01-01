import { parseJson } from '@sacty/contracts/json';
import { newId } from '@sacty/contracts/digest';
import type { Operation } from '@sacty/contracts/operations';
import { checkInput } from '@sacty/application/errors';
import { isOperationRequest, isOperationDecision } from '@sacty/domain/operations';
import type { Command } from './command.js';
import { invalid, Options, splitTask } from './arguments.js';
import { printJson, printLines, printTask } from './output.js';

export const operationCommands = new Map<string, Command>([
  [
    'operations',
    {
      usage: 'operations',
      async run(args, ctx) {
        new Options().parse(args);
        const choices = await ctx.service.operations(ctx.signal);
        if (ctx.json) return printJson(ctx, choices);
        printLines(
          ctx,
          choices.flatMap((item) => [
            item.connection + ' · ' + item.project + ' · ' + item.label,
            item.effect,
            ...(item.values ? ['選択肢 ' + item.values.join(' / ')] : []),
            'binding ' + item.binding,
          ]),
        );
      },
    },
  ],
  [
    'operate',
    {
      usage: 'operate [-key KEY] < request.json',
      async run(args, ctx) {
        const opts = new Options(),
          key = opts.text('key', newId());
        opts.parse(args);
        const body = await ctx.read(32 * 1024);
        const input = checkInput(() => parseJson(body));
        if (!isOperationRequest(input)) throw invalid('接続名、登録版、指示、操作方法を指定してください');
        return printTask(ctx, await ctx.service.startOperation(input, key.value, ctx.creator, ctx.signal));
      },
    },
  ],
  [
    'operation-decision',
    {
      usage: 'operation-decision ID < decision.json',
      async run(args, ctx) {
        const [id, rest] = splitTask(args);
        new Options().parse(rest);
        const body = await ctx.read(8 * 1024);
        const input = checkInput(() => parseJson(body));
        if (!isOperationDecision(input)) throw invalid('確認した版と次の操作を指定してください');
        return printTask(ctx, await ctx.service.decideOperation(id, input, ctx.creator, ctx.signal));
      },
    },
  ],
]);
export function operationLines(op?: Operation): string[] {
  if (!op) return [];
  const results = {
    read: '読み取り済み',
    suggested: '提案のみ',
    applied: '反映確認済み',
    unchanged: '変更不要',
    matched: '現在値は一致、更新者は未確認',
  };
  return [
    '外部操作 ' + op.choice.connection + ' · ' + op.choice.label,
    op.choice.effect,
    ...(op.attempt && op.step === 'pending'
      ? [
          '照合対象 ' + op.attempt.key,
          '反映不明での終了が可能な時刻 ' + new Date(op.attempt.until + 600000).toISOString(),
        ]
      : []),
    ...(op.previous ? ['参照した依頼 ' + op.previous] : []),
    ...(op.before ? ['変更前 ' + op.before.value + ' (' + op.before.version + ')'] : []),
    ...(op.proposed ? ['変更案 ' + op.proposed] : []),
    ...(op.after ? ['確認値 ' + op.after.value + ' (' + op.after.version + ')'] : []),
    ...(op.notice ? [op.notice] : []),
    ...(op.result ? [results[op.result]] : []),
  ];
}
