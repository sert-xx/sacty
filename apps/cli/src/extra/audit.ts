import type { AuditView, Concern, Gap, Trace, Advice } from '@sacty/contracts/audit';
import { checkInput } from '@sacty/application/errors';
import { auditAction } from '@sacty/domain/audit/input';
import type { Command, ExtraContext } from './command.js';
import { invalid, Options, splitTask } from './arguments.js';
import { printJson, printLines } from './output.js';

const meanings: Record<Concern | Gap, string> = {
  changed: '承認・公開後の版の不一致',
  unchecked: '納品した版と検証結果が一致しません',
  unanswered: '採用した指摘の扱いを確認できません',
  repeated_return: '同じ差分への差し戻しが反復',
  repeated_failure: '同じ検証の失敗が反復',
  partial_delivery: '一括依頼の一部だけ適用',
  combination: '対象間の組み合わせに未達',
  incident: '納品後の報告',
  missing_evidence: '原典を確認できません',
  partial_feed: 'PRでのやり取りに未取得の範囲があります',
  untracked: '総合判断または過去の指摘への応答を追跡できません',
  superseded: '別の版に移ったため未点検',
  no_merge_record: 'マージは未確認',
};
const states: Record<Advice['state'], string> = {
  waiting: '分析待ち',
  running: '分析中',
  releasing: '分析環境の回収中',
  cleanup: '分析環境が残っています。audit-cleanup でこの版の回収だけを再試行できます',
  received: '原因候補と改善案',
  unavailable: '現在の権限や設定では分析できません',
  failed: '分析結果を取得できません',
};

function trace(t: Trace) {
  return [
    t.task,
    t.ref && '-ref ' + t.ref,
    t.revision && 'r' + t.revision,
    t.digest?.slice(0, 12),
    t.prior_check && '（前回の納品までに実施）',
  ]
    .filter(Boolean)
    .join(' ');
}

function show(ctx: ExtraContext, entry?: AuditView) {
  if (ctx.json) return printJson(ctx, entry ?? null);
  if (!entry) return printLines(ctx, ['この依頼に監査記録はまだありません']);
  const { delivery, revision, scan, advice, assessments, reports, prior } = entry;
  const lines = [
    '納品版 ' + delivery.revision + ' / 監査版 ' + revision + (entry.current ? '' : '（過去の版）'),
  ];
  if (delivery.previous) lines.push('前の納品版 ' + delivery.previous);
  if (delivery.head) lines.push('PR ' + delivery.head);
  if (delivery.digest) lines.push('成果 ' + delivery.digest);
  if (!scan) lines.push('点検待ち');
  else {
    lines.push(
      scan.findings.length
        ? '気になる点 ' + scan.findings.length + '件'
        : scan.gaps.length
          ? '確認できない項目があります'
          : reports?.length
            ? '利用者からの報告があります'
            : '点検した記録に異常の兆候はありません',
    );
    for (const item of [...scan.findings, ...scan.gaps]) lines.push(meanings[item.code] + '  ' + trace(item));
    for (const evidence of scan.evidence) lines.push('根拠  ' + trace(evidence));
  }
  for (const r of reports ?? []) lines.push('報告 ' + r.by.name + '  ' + trace(r), r.note);
  for (const item of [...(prior ?? []), ...(advice ? [advice] : [])]) {
    lines.push(states[item.state]);
    if (item.cause) lines.push(item.cause);
    if (item.improvement) lines.push(item.improvement);
    for (const limit of item.limits ?? []) lines.push('確認できない点 ' + limit);
    const cost = item.cost;
    if (cost)
      lines.push(
        '分析 ' +
          cost.attempts +
          '試行 / 概算 ' +
          (cost.usd === undefined ? '不明' : '$' + cost.usd.toFixed(4)) +
          (cost.unknown || cost.partial ? '（一部不明）' : ''),
      );
  }
  for (const a of assessments ?? [])
    lines.push((a.choice === 'keep' ? '改善候補に残す' : '見送り') + ' ' + a.by.name + '  ' + a.reason);
  if (reports?.length && (assessments?.at(-1)?.reports ?? 0) < reports.length)
    lines.push('新しい報告が未判定です');
  if (advice?.state === 'received' && (advice.reportCount ?? 0) < (reports?.length ?? 0))
    lines.push('分析後に新しい報告があります。必要なら audit-retry で分析を再依頼できます');
  return printLines(ctx, lines);
}

function command(kind: 'report' | 'assess' | 'retry' | 'rescan' | 'cleanup', extra = ''): Command {
  return {
    usage: 'audit-' + kind + ' ID -delivery N -rev N' + extra,
    async run(args, ctx) {
      const [id, rest] = splitTask(args);
      const opts = new Options(),
        delivery = opts.integer('delivery'),
        revision = opts.integer('rev');
      const task = kind === 'report' ? opts.text('task') : undefined;
      const ref = kind === 'report' ? opts.text('ref') : undefined;
      const note = kind === 'report' ? opts.text('note') : undefined;
      const reason = kind === 'assess' ? opts.text('reason') : undefined;
      const choice = kind === 'assess' ? opts.text('choice') : undefined;
      opts.parse(rest);
      const input = {
        kind,
        delivery: delivery.value,
        revision: revision.value,
        ...(kind === 'assess' && { choice: choice?.value, reason: reason?.value }),
        ...(kind === 'report' && { note: note?.value }),
        ...(ref?.value && { ref: ref.value }),
        ...(task?.value && { task: task.value }),
      };
      const action = checkInput(() => auditAction(input));
      return show(ctx, await ctx.service.assess(id, action, ctx.creator, ctx.signal));
    },
  };
}

export const auditCommands = new Map<string, Command>([
  [
    'audit',
    {
      usage: 'audit ID [-delivery N]',
      async run(args, ctx) {
        const [id, rest] = splitTask(args);
        const opts = new Options(),
          delivery = opts.integer('delivery');
        opts.parse(rest);
        if (rest.length && delivery.value < 1) throw invalid('納品した版を1以上の整数で指定してください');
        return show(ctx, await ctx.service.audit(id, delivery.value || undefined, ctx.signal));
      },
    },
  ],
  ['audit-report', command('report', ' -note TEXT [-task ID] [-ref REF]')],
  ['audit-assess', command('assess', ' -choice keep|dismiss -reason TEXT')],
  ['audit-retry', command('retry')],
  ['audit-rescan', command('rescan')],
  ['audit-cleanup', command('cleanup')],
]);
