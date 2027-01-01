import { conditionLines } from '../extra/develop.js';
import type { Config } from '@sacty/contracts/config';
import { Stage } from '@sacty/contracts/policy';
import {
  ActionKind,
  type Artifact,
  type Detail,
  OutputKind,
  SelectionMethod,
  State,
  type Task,
  TaskMode,
} from '@sacty/contracts/task';
import { amendmentRevision } from '@sacty/domain/policy';
import { latest, orchestrated } from '@sacty/domain/task';

import { row, shortDigest } from '../extra/output.js';
import { approvalLines } from './approval.js';
import { overviewLines } from './artifact.js';
import { costBrief, dollars, resumeLines } from './costs.js';
import { evidenceLines } from './evidence.js';
import { judgmentLines } from './judgment.js';
import {
  baselineRecord,
  brief,
  creatorName,
  definitionLines,
  publishUnconfirmed,
  requestCommand,
  splitAnswers,
  taskStatus,
} from './labels.js';
import { pageLines } from './page.js';
import { methodLines, offeredActions, pullLines, updatesPull } from './pull.js';
import { pullReviewLines } from './pull-review.js';
import { sourceLines } from './sources.js';

const methodNames: Readonly<Record<SelectionMethod, string>> = {
  requested: '依頼で指定',
  single: '使える環境が 1 件',
  rule: '登録内容と調査結果から決定',
  agent: 'AI が選択',
};

/** Without the settings, the suggestions that depend on them are left out. */
export function detailLines(detail: Detail, config: Config | undefined): string[] {
  const { task, artifact } = detail;
  const lines = [
    ...headingLines(task),
    ...environmentLines(task),
    ...unmetLines(detail),
    ...sourceLines(detail),
    ...developmentLines(detail),
  ];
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
  const provisional = undecidedRules(task) ? '（仮）' : '';
  const lines = [
    `${input.title}  ·  ${taskStatus(task)} / ${task.stage}  ·  r${task.revision}`,
    `${task.id}  ·  ${input.project}@${shortDigest(task.base)}  ·  ${input.context}${provisional} / ${input.backend}`,
    row('作成者', creatorName(task)),
  ];
  // The author of an issue is often not the person who made the request.
  if (task.issue_author !== undefined) lines.push(row('Issue の著者', task.issue_author.name));
  if (task.issue_url) lines.push(row('Issue', task.issue_url));
  return [...lines, ...definitionLines(task), ...methodLines(task)];
}

/**
 * Until an agent has chosen, the record holds the first candidate and the image
 * that the choice itself runs in. Neither is a result, also if the choice failed.
 */
function undecided({ environment, stage }: Task): boolean {
  return environment !== undefined && stage === Stage.choose;
}

/** The rules are chosen together with the environment, unless the definition has selected them. */
function undecidedRules(task: Task): boolean {
  return undecided(task) && task.definition === undefined;
}

/** For a person who reads the JSON, where the first candidate looks the same as a choice. */
export function undecidedLines(task: Task): string[] {
  if (!undecided(task)) return [];
  const rules = undecidedRules(task) ? '、task.input.context' : '';
  const fields = `task.input.environment、task.environment の name と image${rules}`;
  return [row('作業環境', '未選択', `JSON の ${fields} は仮の値です`)];
}

function environmentLines(task: Task): string[] {
  const { base_image: base, environment, input, runs } = task;
  const lines: string[] = [];
  if (environment === undefined || undecided(task)) {
    if (environment !== undefined) {
      const { candidates = [] } = environment.survey;
      lines.push(row('作業環境', '未選択', environment.reason));
      if (candidates.length > 0) lines.push(row('  候補', candidates.join('、')));
    }
    if (base !== undefined) lines.push(row('基本の作業環境', base.reference, `固定した実体 ${base.id}`));
    // Earlier records only have the reference, which can stand for another content by now.
    else if (runs > 0) lines.push(row('基本の作業環境', 'イメージの実体は記録されていません'));
  } else {
    const { name, reason, image, baseline, resolved } = environment;
    lines.push(row(`作業環境 ${name}`, reason, image));
    const agent = environment.chosen_by_orchestrator === true ? SelectionMethod.agent : undefined;
    const method = environment.method ?? agent;
    if (method !== undefined) lines.push(row('  選び方', methodNames[method]));
    if (resolved !== undefined) lines.push(row('  固定した実体', resolved.id));
    if (baseline !== undefined) {
      const { passed, checks, owner } = baseline;
      const result = passed ? '合格' : '変更前から失敗あり';
      lines.push(row('変更前の検証', result, `${checks.length} 件（記録 ${owner}）`));
      // The first failure ends the run, so only the last check can have failed.
      const failed = passed ? undefined : checks.at(-1);
      if (failed !== undefined) {
        lines.push(row(`  検証 ${checks.length}`, `終了コード ${failed.exit} で失敗`));
        lines.push(row('  コマンドと出力', baselineRecord(task)));
      }
    }
  }
  return [...lines, ...(input.from ?? []).map((ref, i) => row(`参照元 @${i + 1}`, `artifact ${ref}`))];
}

/** Shown beside a result as well, because nothing can be delivered before a person has answered. */
function unmetLines({ actions, task }: Detail): string[] {
  const { answers, id, revision, unmet } = task;
  const lines = splitAnswers(answers).unmet.flatMap(({ answer, question, revision: at = 0 }) => [
    row('未実施の作業への回答', `r${at}`, brief(answer)),
    row('  問い', brief(question)),
  ]);
  if (unmet === undefined) return lines;
  lines.push('依頼に必要な作業を実施できないため、納品や承認に進めません。');
  for (const { done, feature, reason, remaining } of unmet.items) {
    lines.push(row('未実施', feature), row('  残る作業', remaining), row('  必要な理由', reason));
    if (done !== '') lines.push(row('  分かったこと（未検証）', done));
  }
  if (actions.includes(ActionKind.answer)) {
    lines.push(
      row('回答', `answer ${id} -rev ${revision} -note '…'`),
      '  確かめた結果を書きます。不要な作業は、不要と書きます。',
    );
  }
  return lines;
}

function deliveredLines(detail: Detail, artifact: Artifact, config: Config | undefined): string[] {
  const { task, source_warning: warning } = detail;
  const { input_tokens: received, output_tokens: sent } = task.usage;
  const lines = overviewLines(artifact);
  if (artifact.content.page !== undefined) lines.push(...pageLines(task, config));
  lines.push('', row('原文と訂正', `artifact ${artifact.ref}`));
  if (latest(task)?.withdrawn !== true && !warning) {
    lines.push(row('次の依頼', requestCommand(task, [artifact.ref])), ...targetLines(task));
  }
  lines.push(row(`実行 ${task.runs} 回`, `入力 ${received} / 出力 ${sent} トークン`));
  return [...lines, ...costBrief(detail)];
}

function targetLines({ definition, input }: Task): string[] {
  if (definition === undefined || input.target !== undefined) return [];
  return [row('  開発に進めるとき', '-target で対象を加える', `名前は projects ${input.project}`)];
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
  if (task.runs > 0) lines.push(runLine(detail));
  lines.push(...costBrief(detail));
  if (task.demo) lines.push('デモ応答を使用。検証コマンドは実行されます。');
  // The list of unmet work is already shown in full, and this message only shortens it.
  const listed = task.unmet !== undefined && task.problem?.code === 'unmet';
  if (task.problem !== undefined && !listed) lines.push(task.problem.message);
  return lines;
}

function runLine({ cost, task }: Detail): string {
  const { demo, max_reworks: limit, reworks, runs, usage } = task;
  const { input_tokens: received, output_tokens: sent, reported_usd: estimate = 0 } = usage;
  const cells = [`試行 ${runs} 回`, `自動修正 ${reworks}/${limit} 回`];
  if (received > 0 || sent > 0) cells.push(`入力 ${received} / 出力 ${sent} トークン`);
  // The lines about the cost already have it for a task with such records.
  if (estimate > 0 && (demo || cost === undefined)) cells.push(`CLI の見積額 ${dollars(estimate)}`);
  return row(...cells);
}

/** What the person and the agents have agreed on so far. */
function agreementLines(detail: Detail): string[] {
  const { task, criteria = [], decision_notice: notice, exchange } = detail;
  const lines = [...proposalLines(task), ...scheduleLines(task)];
  if (!orchestrated(task)) {
    for (const name of ['plan', ...task.input.lenses]) {
      const pair = task.answers?.[name];
      if (pair !== undefined) lines.push(row('回答', name, `${pair.question} ${brief(pair.answer)}`));
    }
  }
  // The last request of a person is shown in full next to the change.
  const repeated = exchange?.asked.detail.endsWith(task.guidance ?? '') === true;
  if (task.guidance && !repeated) lines.push(row('補足', brief(task.guidance)));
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
    lines.push(row('試作から依頼', requestCommand(task, [output.ref])));
  }
  return lines;
}

function nextLines(detail: Detail): string[] {
  const { task, history } = detail;
  const actions = offeredActions(detail);
  const lines = task.published_url ? [task.published_url] : [];
  if (actions.length > 0) lines.push(row('次の操作', actions.join(' / ')));
  lines.push(...resumeLines(detail), ...approvalLines(detail), ...continuationLines(detail));
  if (actions.includes(ActionKind.cleanup)) {
    const reason = history.at(-1)?.detail;
    lines.push('未処理の片付けがあります。', ...(reason ? [reason] : []));
  }
  // A published draft can be compared as well, but nothing about it is uncertain.
  if (task.state === State.publishing && actions.includes(ActionKind.reconcile)) {
    lines.push(...reconciliationLines(task));
  }
  return [...lines, ...pullLines(detail), ...pullReviewLines(detail)];
}

/**
 * A question about a registered project has no environment, and a redirection
 * adds none. Only a new request can turn its proposal into a change.
 */
function developmentLines({ task, develop }: Detail): string[] {
  if (!develop) return [];
  const { id, revision, input, development } = task;
  return [
    ...(development ? conditionLines(development.conditions) : []),
    ...(!input.target ? [row('対象の候補・環境', `projects ${input.project}`)] : []),
    row(
      develop === 'inspect' ? '点検の準備' : development ? '作業条件を再確認' : '開発の準備',
      `develop ${id} -rev ${revision} -target ${input.target ?? '対象名'}`,
    ),
  ];
}

function continuationLines({ task, actions, source_warning: warning, develop }: Detail): string[] {
  if (develop || task.development) return [];
  const { definition, state, unmet } = task;
  if (state !== State.proposal || definition === undefined || unmet !== undefined) return [];
  if (actions.includes(ActionKind.approve)) return [];
  const lines = [
    '作業環境を決めずに受け付けた相談のため、この提案は承認できません。redirect でやり直しても同じです。',
  ];
  const output = latest(task);
  if (output === undefined || output.withdrawn === true || warning) return lines;
  return [
    ...lines,
    row('開発に進める', requestCommand(task, [output.ref], TaskMode.plan)),
    ...targetLines(task),
    '  この提案を引き継いだ新しい依頼です。届いた提案は approve で承認できます。',
  ];
}

/** A lost reply does not mean that nothing was written, so nobody should start over. */
function reconciliationLines(task: Task): string[] {
  if (!publishUnconfirmed(task)) {
    return ['GitHub に照会しています。開始から3分たっても終わらない場合だけ照合してください。'];
  }
  const { id, revision, candidate, github = '', pr_first: first } = task;
  const version = first === true ? '検証済みの差分' : '承認済みの差分';
  const advice = updatesPull(task)
    ? [
        '修正が届いている可能性があるため、別の PR は作らずに照合します。先に GitHub で PR の状態を確かめます。',
        '反映済みなら確認だけを行い、前の版のまま開いた下書きなら同じ差分で更新します。',
      ]
    : [
        '公開が届いている可能性があるため、作り直さずに照合します。',
        '一致するドラフト PR があればそれを使い、なければ同じ差分から作成します。',
      ];
  return [
    ...advice,
    row('対象', `${version} ${shortDigest(candidate?.digest ?? '')}`, github),
    row('照合', `reconcile ${id} -rev ${revision}`),
  ];
}
