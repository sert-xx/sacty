import type { StageOptions } from '@sacty/contracts/staffing';
import { isReassignment } from '@sacty/domain/staffing';
import type { Command } from './command.js';
import { invalid, Options, splitTask } from './arguments.js';
import { printTask } from './output.js';

export const reassign: Command = {
  usage: 'reassign ID -rev N -stage STAGE -provider codex|claude|auto [-restart]',
  async run(args, ctx) {
    const [id, rest] = splitTask(args);
    const opts = new Options();
    const revision = opts.integer('rev'),
      stage = opts.text('stage'),
      provider = opts.text('provider'),
      restart = opts.flag('restart');
    opts.parse(rest);
    const input = {
      revision: revision.value,
      stage: stage.value,
      provider: provider.value,
      when: restart.value ? 'restart' : 'next',
    };
    if (!isReassignment(input) || input.revision < 1 || (restart.value && input.provider === 'auto'))
      throw invalid('show で確認した版、工程、担当を指定してください。-restart では交代先を明示してください');
    return printTask(ctx, await ctx.service.reassign(id, input, ctx.creator, ctx.signal));
  },
};
export function staffingLines(list: StageOptions[] = []): string[] {
  if (!list.length) return [];
  return [
    '工程別の担当（入出力の基本単価は100万トークン当たりの米ドル）',
    ...list.map((item) => {
      const choices = item.choices
        .map((a) =>
          [
            a.provider,
            a.model,
            a.auth,
            a.destination,
            '入力 ' + (a.rates?.input ?? '不明') + ' / 出力 ' + (a.rates?.output ?? '不明'),
          ]
            .filter(Boolean)
            .join(' '),
        )
        .join('、');
      const restart = item.restart
        ? '。今の ' +
          item.restart +
          ' 件を停止してやり直す場合は -restart。中断分の費用が不明になることがあります'
        : '';
      return (
        item.stage +
        ' ' +
        (item.current ? '現在 ' + item.current + '、' : '') +
        '次回 ' +
        (item.preferred ?? 'auto') +
        '　' +
        choices +
        restart
      );
    }),
  ];
}
