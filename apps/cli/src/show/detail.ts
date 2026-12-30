import type { Config } from '@sacty/contracts/config';
import { Stage } from '@sacty/contracts/policy';
import { ActionKind, type Artifact, type Detail, OutputKind, State, type Task } from '@sacty/contracts/task';
import { amendmentRevision } from '@sacty/domain/policy';
import { latest, orchestrated } from '@sacty/domain/task';

import { row, shortDigest } from '../extra/output.js';
import { overviewLines } from './artifact.js';
import { evidenceLines } from './evidence.js';
import { judgmentLines } from './judgment.js';
import { brief, creatorName, publishUnconfirmed, taskStatus } from './labels.js';
import { pageLines } from './page.js';
import { sourceLines } from './sources.js';

/** Without the settings, the suggestions that depend on them are left out. */
export function detailLines(detail: Detail, config: Config | undefined): string[] {
  const { task, artifact } = detail;
  const lines = [...headingLines(task), ...environmentLines(task), ...sourceLines(detail)];
  const stopped = (task.outputs ?? []).filter(({ withdrawn }) => withdrawn === true);
  lines.push(...stopped.map(({ ref }) => row('引き継ぎ停止中', ref)));
  if (artifact !== undefined) return [...lines, ...deliveredLines(detail, artifact, config)];
  return [
    ...lines,
    ...progressLines(detail),
    ...agreementLines(detail),
    ...outputLines(detail, config),
    ...evidenceLines(detail),
    ...nextLines(detail),
  ];
}

function headingLines(task: Task): string[] {
  const { input } = task;
  const lines = [
    `${input.title}  ·  ${taskStatus(task)} / ${task.stage}  ·  r${task.revision}`,
    `${task.id}  ·  ${input.project}@${shortDigest(task.base)}  ·  ${input.context} / ${input.backend}`,
    row('作成者', creatorName(task)),
  ];
  // The author of an issue is often not the person who made the request.
  if (task.issue_author !== undefined) lines.push(row('Issue の著者', task.issue_author.name));
  if (task.issue_url) lines.push(row('Issue', task.issue_url));
  return lines;
}

function environmentLines({ environment, input }: Task): string[] {
  const lines: string[] = [];
  if (environment !== undefined) {
    const { name, reason, image, baseline } = environment;
    lines.push(row(`作業環境 ${name}`, reason, image));
    if (baseline !== undefined) {
      const { passed, checks, owner } = baseline;
      const result = passed ? '合格' : '変更前から失敗あり';
      lines.push(row('基準版の検証', result, `${checks.length} 件（記録 ${owner}）`));
    }
  }
  return [...lines, ...(input.from ?? []).map((ref, i) => row(`参照元 @${i + 1}`, `artifact ${ref}`))];
}

function deliveredLines(detail: Detail, artifact: Artifact, config: Config | undefined): string[] {
  const { task, source_warning: warning } = detail;
  const { input_tokens: received, output_tokens: sent } = task.usage;
  const lines = overviewLines(artifact);
  if (artifact.content.page !== undefined) lines.push(...pageLines(task, config));
  lines.push('', row('原文と訂正', `artifact ${artifact.ref}`));
  if (latest(task)?.withdrawn !== true && !warning) {
    lines.push(row('次の依頼', `create -project ${task.input.project} -from ${artifact.ref} -title '…'`));
  }
  return [...lines, row(`実行 ${task.runs} 回`, `入力 ${received} / 出力 ${sent} トークン`)];
}

function progressLines(detail: Detail): string[] {
  const { task } = detail;
  const lines = task.route_reason ? [row('選択理由', task.route_reason)] : [];
  if (orchestrated(task)) lines.push(...judgmentLines(detail));
  const paths = (label: string, names: readonly string[] = []): string[] =>
    names.length === 0 ? [] : [row(label, brief(names.join('、')))];
  lines.push(...paths(task.remote_source === true ? 'GitHub 取得対象' : '送信対象', task.source_paths));
  const { loads, files, sent_bytes: sent, received_bytes: received } = task.traffic;
  if (loads > 0) {
    const traffic = `統括の送信 / 受信 ${sent} / ${received} B（認証を除く依頼・結果の JSON）`;
    lines.push(row(`ソース取得 ${loads} 回（直近 ${files} ファイル）`, traffic));
  }
  lines.push(...paths('変更範囲', task.input.allowed_paths), ...paths('修正先', task.revision_paths));
  if (task.runs > 0) lines.push(runLine(task));
  if (task.demo) lines.push('デモ応答を使用。検証コマンドは実行されます。');
  if (task.problem !== undefined) lines.push(task.problem.message);
  return lines;
}

function runLine({ runs, reworks, max_reworks: limit, usage }: Task): string {
  const { input_tokens: received, output_tokens: sent, reported_usd: cost = 0 } = usage;
  const cells = [`試行 ${runs} 回`, `自動修正 ${reworks}/${limit} 回`];
  if (received > 0 || sent > 0) cells.push(`入力 ${received} / 出力 ${sent} トークン`);
  if (cost > 0) cells.push(`CLI 報告額 $${cost.toFixed(4)}`);
  return row(...cells);
}

/** What the person and the agents have agreed on so far. */
function agreementLines(detail: Detail): string[] {
  const { task, criteria = [], decision_notice: notice } = detail;
  const lines = [...proposalLines(task), ...scheduleLines(task)];
  if (!orchestrated(task)) {
    for (const name of ['plan', ...task.input.lenses]) {
      const pair = task.answers?.[name];
      if (pair !== undefined) lines.push(row('回答', name, `${pair.question} ${brief(pair.answer)}`));
    }
  }
  if (task.guidance) lines.push(row('補足', brief(task.guidance)));
  const { from = [] } = task.input;
  if (task.study !== undefined && from.length === 1) {
    lines.push(row('知識案の出典', from[0], task.study.ref));
  }
  if (notice) lines.push(notice);
  for (const { ref, name, url, edition } of task.knowledge_prs ?? []) {
    lines.push(ref ? row('決定の提案', ref, name, url) : row('Git への提案', edition, url));
  }
  const amended = amendmentRevision(task.amendments);
  if (amended > 0) lines.push(`現在の条件（r${amended} で変更）`);
  lines.push(...criteria.map((criterion, i) => `${i + 1}. ${criterion}`));
  return [...lines, ...basisLines(task, criteria)];
}

function proposalLines(task: Task): string[] {
  const { brief: proposal, candidate, parts = [], stage, state, work_order: order } = task;
  // The orchestrator judges against the criteria, so its later overview needs no proposal.
  if (proposal === undefined || (orchestrated(task) && candidate !== undefined)) return [];
  const earlier = stage === Stage.plan && state !== State.proposal;
  const lines = [row(earlier ? '前回の提案' : '目的', proposal.goal)];
  for (const [i, step] of proposal.approach.entries()) {
    const saved = order === undefined && parts[i]?.id ? '（保存済み）' : '';
    lines.push(row(proposal.parallel === true ? `分担 ${i + 1}${saved}` : '方針', step));
  }
  lines.push(...proposal.excludes.map((text) => row('対象外', text)));
  if (proposal.question !== '' && state === State.proposal) lines.push(row('確認', proposal.question));
  return lines;
}

function scheduleLines({ schedules, work_order: order }: Task): string[] {
  const last = schedules?.at(-1);
  if (last === undefined) return [];
  return [
    row(`分担の見直し（r${last.revision}）`, last.schedule.reason),
    ...last.schedule.groups.map((group, i) => {
      const active = order?.group === i + 1 ? '（作業中・未検証）' : '';
      return row(`順序 ${i + 1}${active}`, group.join(' / '));
    }),
  ];
}

function basisLines({ proposal_evidence: evidence = [] }: Task, criteria: readonly string[]): string[] {
  return evidence.map(({ condition, fact, ref, source, line = 0, quote }) => {
    // An amendment can move a condition or remove it.
    const position = condition ? criteria.indexOf(condition) : -1;
    const named = condition ? `提案時の条件「${condition}」` : '提案全体';
    const label = position < 0 ? named : `条件${position + 1}`;
    return row(`${label}の根拠`, fact, `${ref || source}:${line}「${quote}」`);
  });
}

function outputLines(detail: Detail, config: Config | undefined): string[] {
  const { task, source_warning: warning } = detail;
  const output = latest(task);
  if (output?.kind === OutputKind.plan) return [row('提案時の原文と根拠', `artifact ${output.ref}`)];
  if (output?.kind !== OutputKind.trial) return [];
  const lines = [row('最後に記録した試作', output.title, `artifact ${output.ref}`)];
  if (output.withdrawn === true) {
    const holds = (output.holds ?? []).map((ref) => row('停止の理由', `recall ${task.id} -ref ${ref}`));
    return [...lines, 'この試作の引き継ぎと新たな納品は停止中です。', ...holds];
  }
  // Only an orchestrator can continue from a trial.
  if (!warning && config?.defaults.orchestrator) {
    lines.push(row('試作から依頼', `create -project ${task.input.project} -from ${output.ref} -title '…'`));
  }
  return lines;
}

function nextLines({ task, actions, history }: Detail): string[] {
  const lines = task.published_url ? [task.published_url] : [];
  if (actions.length > 0) lines.push(row('次の操作', actions.join(' / ')));
  if (actions.includes(ActionKind.cleanup)) {
    const reason = history.at(-1)?.detail;
    lines.push('未処理の片付けがあります。', ...(reason ? [reason] : []));
  }
  if (actions.includes(ActionKind.reconcile)) lines.push(...reconciliationLines(task));
  return lines;
}

/** A lost reply does not mean that nothing was written, so nobody should start over. */
function reconciliationLines(task: Task): string[] {
  if (!publishUnconfirmed(task)) {
    return ['GitHub に照会しています。開始から3分たっても終わらない場合だけ照合してください。'];
  }
  const { id, revision, candidate, github = '' } = task;
  return [
    '公開が届いている可能性があるため、作り直さずに照合します。',
    '一致するドラフト PR があればそれを使い、なければ同じ差分から作成します。',
    row('対象', `承認済みの差分 ${shortDigest(candidate?.digest ?? '')}`, github),
    row('照合', `reconcile ${id} -rev ${revision}`),
  ];
}
