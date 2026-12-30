import type { Answer, RepairBase, SampleStatus } from '@sacty/contracts/job';
import type {
  CorrectionBasis,
  DecisionRecord,
  Report,
  Reports,
  Response,
  ResponseUse,
  Signal,
  Verdict,
} from '@sacty/contracts/policy';
import { ControllerReport, Stage } from '@sacty/contracts/policy';
import type {
  BehaviorRun,
  BehaviorTrend,
  Detail,
  Reconsideration,
  Task,
  Withdrawal,
} from '@sacty/contracts/task';
import { orderedAnswers } from '@sacty/domain/job';
import { decisionRef, repairText } from '@sacty/domain/policy';

import { splitAnswers } from '../show/labels.js';
import { Options, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { printJson, printLines, row, shortDigest } from './output.js';

const verdictNames: Readonly<Record<Verdict, string>> = {
  pass: '合格',
  change: '要修正',
  unsure: '回答待ち',
  needs_check: '検証の追加待ち',
  pending: '未確定',
};
const useNames: Readonly<Record<ResponseUse, string>> = {
  fix: '修正',
  keep: '解消と判断',
  dismiss: '見送り',
  ask: '確認',
};
const earlierUseNames: Readonly<Record<ResponseUse, string>> = {
  ...useNames,
  fix: '修正が必要',
  dismiss: '撤回',
};
const basisNames: Readonly<Record<CorrectionBasis, string>> = {
  explicit: '明示された条件',
  necessary: '目的に必要な条件',
  regression: '変更前の動作',
};
/** In the order of their display. */
const reportNames: Readonly<Record<Report['lens'], string>> = {
  acceptance: '受け入れ条件',
  scope: '委任範囲',
  maintenance: '既存の動作',
  verification: '検査対象の比較',
  comparison: '操作の比較',
  earlier: '以前の問題の再確認',
};
const repairBaseNames: Readonly<Record<RepairBase, string>> = {
  current: '現案',
  original: '原版',
  previous: '直前の候補',
};
const sampleNames: Readonly<Record<SampleStatus, string>> = {
  ok: '同じ結果を2回確認',
  unstable: '再実行で結果が変化',
  invalid: '出力形式を確認できず',
  unavailable: '実行できず',
  timeout: '時間切れ',
};
const trendTexts: Readonly<Record<BehaviorTrend, string>> = {
  unchanged: '前の候補と同じ出力です。',
  changed: '前の候補とも異なります。',
  returned: '一度変わった結果が以前の値に戻りました。',
};

export const decisions: Command = {
  usage: 'decisions ID',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    new Options().parse(rest);
    const detail = await context.service.detail(id, context.signal);
    if (context.json) printJson(context, decisionView(detail));
    else printLines(context, decisionLines(detail));
  },
};

/** A past conclusion never stands for the current version, so only `judgment` is in force. */
function decisionView(detail: Detail) {
  const { task, withdrawn = [] } = detail;
  return {
    judgment: detail.judgment ?? null,
    reports: currentReports(detail),
    decisions: task.decisions ?? [],
    answers: orderedAnswers(task.answers),
    criteria: detail.criteria ?? [],
    amendments: task.amendments ?? [],
    behavior: task.behavior ?? [],
    measuring: task.measuring ?? null,
    current_behavior: currentBehavior(detail) ?? null,
    watched_values: detail.watched_values ?? [],
    reconsideration: detail.reconsideration ?? null,
    ...(withdrawn.length > 0 ? { withdrawn } : {}),
  };
}

/** The last decision keeps every report that it answered, including those of the controller. */
function currentReports({ task, judgment }: Detail): Reports {
  const answered = judgment === undefined ? undefined : task.decisions?.at(-1)?.reports;
  return answered ?? task.reports ?? {};
}

function currentBehavior({ task, current_behavior_id: id }: Detail): BehaviorRun | undefined {
  return id === undefined ? undefined : task.behavior?.find((run) => run.id === id);
}

function decisionLines(detail: Detail): string[] {
  const { task, judgment } = detail;
  if (!task.agent_names[Stage.decide]) {
    return [`この依頼の観点別レビューは show ${task.id} で確認できます。`];
  }
  const lines = [
    row(task.demo ? 'デモの総合判断' : 'AI の総合判断', `実行記録は logs ${task.id} で確認できます。`),
    ...reconsiderationLines(detail.reconsideration),
    ...withdrawalLines(task.id, detail.withdrawn ?? []),
  ];
  if (task.measuring !== undefined) lines.push(row('操作の比較', '未完了です。'));
  lines.push(...(detail.watched_values ?? []).map((value) => row('修正した値の推移', value)));
  lines.push(...behaviorLines(detail), ...amendmentLines(task));
  if (judgment === undefined) {
    lines.push('この版の総合判断は未確定です。', ...reportLines(currentReports(detail), []));
  }
  const records = task.decisions ?? [];
  for (const [i, record] of [...records.entries()].reverse()) {
    const current = i === records.length - 1 && judgment !== undefined;
    lines.push(...recordLines(record, i + 1, current));
  }
  return [...lines, ...answerLines(task)];
}

function reconsiderationLines(notice: Reconsideration | undefined): string[] {
  if (notice === undefined) return [];
  return [
    row('注意', '操作の比較だけでは、以前の指摘の解消を確認できていません。'),
    '  値が変わらない、消えた、測定できないなどの理由があります。依頼と照らして、この指摘を「追加修正なし」としてよいか確認してください。',
    row('  以前の判断', notice.previous),
    row('  当時の比較', notice.then),
    row('  今回の比較', notice.now),
    row('  根拠の原文', notice.quote),
    row('  今回の説明', notice.reason),
  ];
}

function withdrawalLines(id: string, withdrawals: readonly Withdrawal[]): string[] {
  if (withdrawals.length === 0) return [];
  const lines = [
    row(
      '注意',
      `以前に直すと決めた問題を ${withdrawals.length} 件撤回しています。納品前に理由を確認してください。`,
    ),
  ];
  for (const { from, item, basis, source, ...withdrawal } of withdrawals) {
    lines.push(row('  問題例', withdrawal.example), row('    必要だった結果', withdrawal.expected));
    if (source) {
      const amended = withdrawal.amended === true ? '（その後に条件の訂正あり）' : '';
      lines.push(row('    当時の根拠', basis === undefined ? '記録なし' : basisNames[basis], source + amended));
    }
    const origin = from === undefined ? '' : `判断 ${from} の修正 ${item ?? 0} → `;
    lines.push(
      row('    撤回の理由', withdrawal.reason),
      row('    経過', `${origin}判断 ${withdrawal.decision} で撤回 · 差分 ${shortDigest(withdrawal.digest)}`),
    );
    if (withdrawal.rejected === true) {
      lines.push(
        row(
          '    現在の扱い',
          '人が判断を不採用にしたため、この撤回は無効です。再開後の判断で改めて確認します。',
        ),
      );
    }
  }
  if (withdrawals.some(({ rejected }) => rejected !== true)) {
    lines.push(
      `  撤回が誤りなら、合格の判断を feedback で不採用にできます。番号は recall ${id} で確認してください。`,
    );
  }
  return lines;
}

function behaviorLines(detail: Detail): string[] {
  const runs = detail.task.behavior ?? [];
  const current = currentBehavior(detail);
  return [...runs.entries()].reverse().flatMap(([i, run]) => {
    const label = run === current ? '現在' : '過去';
    const lines = [
      '',
      row(`${label} · 操作の比較 ${i + 1} · 差分 ${shortDigest(run.digest)}`, behaviorText(run)),
    ];
    if (run.summary) lines.push(`  ${run.summary}`);
    if (run.input) lines.push(row('  入力', run.input));
    for (const [name, sample] of [
      ['原版', run.before],
      ['候補', run.after],
    ] as const) {
      if (sample === undefined) continue;
      const value = sample.value ? [sample.value] : [];
      lines.push(row(`  ${name}`, sampleNames[sample.status], ...value));
    }
    return lines;
  });
}

function behaviorText({ status, trend, before, after }: BehaviorRun): string {
  const movement = trend === undefined ? '' : trendTexts[trend];
  switch (status) {
    case 'skipped':
      return '今回の操作は対象外です。';
    case 'no_input':
      return '操作の提案を取得できず、比較できませんでした。';
    case 'unknown':
      if (before === undefined || after === undefined) return '測定記録が揃っていません。';
      return `判定できない測定があります。原版は${sampleNames[before.status]}、候補は${sampleNames[after.status]}。`;
    case 'unstable_base':
      return '原版の測定結果が前回と異なります。単純に比較できません。';
    case 'same':
      return `同じ操作で原版と候補の出力は一致しました。${movement}`;
    case 'different':
      return `同じ操作で原版と候補の出力が変わりました。${movement}`;
    default:
      return '操作の結果はまだありません。';
  }
}

function amendmentLines({ amendments = [] }: Task): string[] {
  return amendments.map(({ revision, number, before, after }) =>
    row(`r${revision}`, `条件 ${number}`, `${before || '追加'} → ${after}`),
  );
}

function recordLines(record: DecisionRecord, number: number, current: boolean): string[] {
  const { judgment, conditions_revision: revision } = record;
  const label = (current ? '現在' : '過去') + (revision ? `（条件 r${revision}）` : '');
  const verdict = verdictNames[judgment.verdict];
  const lines = [
    '',
    `${label} · 判断 ${number} · 差分 ${shortDigest(record.digest)} · ${verdict}`,
    judgment.action,
  ];
  const repair = repairText(record);
  if (repair !== '') {
    if (judgment.repair_from !== undefined) {
      lines.push(row('修正の起点', repairBaseNames[judgment.repair_from]));
    }
    lines.push(repair);
  }
  if (judgment.reconsider) lines.push(row('再検討の根拠', judgment.reconsider));
  if (judgment.watch !== undefined && judgment.watch.length > 0) {
    lines.push(row('再確認する値', judgment.watch.join('、')));
  }
  return [...lines, ...reportLines(record.reports, judgment.responses)];
}

function reportLines(reports: Reports, responses: readonly Response[]): string[] {
  const replies = new Map(responses.map((response) => [response.ref, response]));
  return Object.entries(reportNames).flatMap(([lens, name]) => {
    const report: Report | undefined = reports[lens];
    if (report === undefined) return [];
    const signals = Object.entries(report.signals).sort(([a], [b]) => (a < b ? -1 : 1));
    return [
      row(`  ${name}`, report.summary),
      ...signals.flatMap(([ref, signal]) => signalLines(lens, ref, signal, replies.get(ref))),
    ];
  });
}

function signalLines(lens: string, ref: string, signal: Signal, reply: Response | undefined): string[] {
  const earlier = lens === ControllerReport.earlier;
  const place = earlier ? earlierPlace(signal) : sourcePlace(signal);
  const lines = [
    row(`    ${replyLabel(lens, reply)} · ${ref}${place}`, signal.fact),
    row(earlier ? '      必要だった結果' : '      影響', signal.impact),
  ];
  if (signal.uncertainty) lines.push(row(earlier ? '      当時の記録' : '      未確認', signal.uncertainty));
  if (reply !== undefined) lines.push(row('      理由', reply.reason));
  return lines;
}

function replyLabel(lens: string, reply: Response | undefined): string {
  if (reply === undefined) return '未判断';
  if (lens === ControllerReport.comparison && reply.use === 'dismiss') return '追加修正なし';
  return (lens === ControllerReport.earlier ? earlierUseNames : useNames)[reply.use];
}

function sourcePlace({ file, line }: Signal): string {
  return file === '' ? '' : ` · ${file}:${line}`;
}

/** The file of an earlier problem names a decision, and its line a correction. */
function earlierPlace({ file, line }: Signal): string {
  const decision = Number(/^decision-([0-9]+)$/.exec(file)?.[1] ?? 0);
  return decision < 1 || line < 1 || file !== decisionRef(decision) ? '' : ` · 判断 ${decision} の修正 ${line}`;
}

function answerLines({ answers }: Task): string[] {
  const { others, unmet } = splitAnswers(answers);
  return [
    ...answerSection('人の回答と指示（古い順）', others),
    ...answerSection('未実施の作業への回答（古い順）', unmet),
  ];
}

function answerSection(title: string, answers: readonly Answer[]): string[] {
  if (answers.length === 0) return [];
  return [
    '',
    title,
    ...answers.flatMap(({ revision = 0, question, answer }) => [row(`r${revision}`, question), `  ${answer}`]),
  ];
}
