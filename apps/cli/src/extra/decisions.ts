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
import { State } from '@sacty/contracts/task';
import { orderedAnswers } from '@sacty/domain/job';
import { repairText } from '@sacty/domain/policy';
import { actions as possibleActions, mergedMeanwhile, overtaken } from '@sacty/domain/task';

import { splitAnswers } from '../show/labels.js';
import { Options, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { printJson, printLines, reviewsPull, row, shortDigest, stoppedTrial } from './output.js';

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
    ...withdrawalLines(detail),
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

/**
 * Where a mistake in the judged version can still be corrected. In the task, a
 * revision stays possible after a rejection. Once the version is in a pull request,
 * a rejection also stops the revision of it. Undefined if no revision leads on.
 */
function correctionPath(task: Task): 'task' | 'pull' | undefined {
  const { pr_first: first, pr_status: status, state } = task;
  if (state === State.canceled || overtaken(task) || mergedMeanwhile(task)) return undefined;
  if (state === State.published && (first !== true || status === 'merged')) return undefined;
  const issued = state === State.published || state === State.publishing || reviewsPull(task);
  return first === true && issued ? 'pull' : 'task';
}

/** Whether the pull request takes no revision until a person allows the use of its version again. */
function haltedPull(task: Task): boolean {
  return correctionPath(task) === 'pull' && stoppedTrial(task) !== undefined;
}

/** What to do about a mistaken withdrawal. `valid` tells whether any of them still holds. */
function correctionLines({ source_warning: warning, task }: Detail, valid: boolean): string[] {
  const { id } = task;
  const path = correctionPath(task);
  const order = `問題例と必要な結果を revise ${id} -note で伝えてください。`;
  if (haltedPull(task)) {
    return [
      '  引き継ぎを停止しているため、同じ PR を直せません。',
      `  直すには、不採用などの追記を feedback の -mode clear で解除し、sharing の -mode resume で再開してから、${order}不採用を解除すると、撤回は有効に戻ります。`,
    ];
  }
  if (!valid) return [];
  if (path === undefined) {
    return [
      '  撤回が誤りなら、問題例と必要な結果を新しい依頼に書いてください。この依頼では、もう修正を反映できません。',
    ];
  }
  if (path === 'task') {
    return [
      `  撤回が誤りなら、合格の判断を feedback で不採用にできます。番号は recall ${id} で確認してください。`,
    ];
  }
  // The task alone does not tell that its sources cannot be used.
  return !warning && possibleActions(task).includes('revise')
    ? [`  撤回が誤りなら、不採用にせず、${order}不採用にすると、再開するまで同じ PR を直せません。`]
    : [
        `  撤回が誤りで直したいときも、不採用にしないでください。再開するまで同じ PR を直せなくなります。revise を使えるようになったら、${order}`,
      ];
}

function withdrawalLines(detail: Detail): string[] {
  const { task } = detail;
  const withdrawals: readonly Withdrawal[] = detail.withdrawn ?? [];
  if (withdrawals.length === 0) return [];
  // A halted pull request takes a revision only after the rejection is lifted, which restores the withdrawal.
  const asksAgain = correctionPath(task) !== undefined && !haltedPull(task);
  const asked = asksAgain ? '再開後の判断で改めて確認します。' : '';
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
      lines.push(row('    現在の扱い', `人が判断を不採用にしたため、この撤回は無効です。${asked}`));
    }
  }
  const valid = withdrawals.some(({ rejected }) => rejected !== true);
  return [...lines, ...correctionLines(detail, valid)];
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

/** The file of an earlier problem names what has adopted it, and its line a correction. */
function earlierPlace({ file, line }: Signal): string {
  const decided = file.replace(/^decision-(?=[1-9][0-9]*$)/, '判断 ');
  const origin = decided.replace(/^pull-(?=[1-9][0-9]*$)/, '公開後レビュー ');
  return line < 1 || origin === file ? '' : ` · ${origin} の修正 ${line}`;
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
