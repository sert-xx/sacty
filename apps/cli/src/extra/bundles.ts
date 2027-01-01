import { parseJson } from '@sacty/contracts/json';
import { newId } from '@sacty/contracts/digest';
import { checkInput } from '@sacty/application/errors';
import { parseBundle, approvalShape } from '@sacty/domain/bundles/plan';
import type { Command } from './command.js';
import { invalid, Options, splitTask } from './arguments.js';
import { printTask } from './output.js';

const start: Command = {
  usage: 'bundle [-key KEY] < request.json',
  async run(args, ctx) {
    const opts = new Options(),
      key = opts.text('key', newId());
    opts.parse(args);
    const body = await ctx.read(96 * 1024);
    const input = checkInput(() => parseBundle(parseJson(body)));
    return printTask(ctx, await ctx.service.startBundle(input, key.value, ctx.creator, ctx.signal));
  },
};
const approve: Command = {
  usage: 'bundle-approve ID < approval.json',
  async run(args, ctx) {
    const [id, rest] = splitTask(args);
    new Options().parse(rest);
    const body = await ctx.read(96 * 1024);
    const data = checkInput(() => parseJson(body));
    if (!approvalShape(data)) throw invalid('確認した版、提案、適用順を JSON で指定してください');
    return printTask(ctx, await ctx.service.approveBundle(id, data, ctx.creator, ctx.signal));
  },
};
const retry: Command = {
  usage: 'combination-retry ID -rev N -name NAME',
  async run(args, ctx) {
    const [id, rest] = splitTask(args);
    const opts = new Options(),
      rev = opts.integer('rev'),
      name = opts.text('name');
    opts.parse(rest);
    if (rev.value < 1 || !name.value) throw invalid('確認した版と検証名を指定してください');
    return printTask(
      ctx,
      await ctx.service.retryCombination(id, rev.value, name.value, ctx.creator, ctx.signal),
    );
  },
};
export const bundleCommands = new Map<string, Command>([
  ['bundle', start],
  ['bundle-approve', approve],
  ['combination-retry', retry],
]);
