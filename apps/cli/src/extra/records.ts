import { ApplicationError } from '@sacty/application/errors';
import type { Journal, Lookup, Recollection, SharingMode, Task } from '@sacty/contracts/task';
import { FeedbackMode, State } from '@sacty/contracts/task';
import { actions as possibleActions, answersEarlier } from '@sacty/domain/task';

import { invalid, Options, splitArtifact, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { printJson, printLines, printTask, row } from './output.js';

const sharingModes: readonly SharingMode[] = ['stop', 'resume'];

export const recall: Command = {
  usage: 'recall ID [-q 検索語] [-offset N]\nrecall ID -ref 原典番号 [-diff]',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const ref = options.text('ref');
    const query = options.text('q');
    const offset = options.integer('offset');
    const diff = options.flag('diff');
    options.parse(rest);
    const lookup: Lookup = {
      ref: ref.value || undefined,
      query: query.value || undefined,
      offset: offset.value || undefined,
      diff: diff.value || undefined,
    };
    const journal = await context.service.recall(id, lookup, context.signal);
    if (context.json) printJson(context, journal);
    else printLines(context, journalLines(journal, lookup));
  },
};

export const feedback: Command = {
  usage: 'feedback ID -rev N -ref 原典番号 -mode watch|withdraw|reject|clear -reason 理由',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const ref = options.text('ref');
    const selected = options.text('mode');
    const reason = options.text('reason');
    options.parse(rest);
    if (revision.value < 1 || ref.value === '' || selected.value === '' || reason.value === '') {
      throw invalid('-rev、-ref、-mode、-reason を指定してください');
    }
    const mode = Object.values(FeedbackMode).find((known) => known === selected.value);
    if (mode === undefined) {
      throw invalid('-mode には watch、withdraw、reject、clear のいずれかを指定してください');
    }
    const task = await context.service.annotate(
      id,
      { revision: revision.value, ref: ref.value, mode, reason: reason.value },
      context.creator,
      context.signal,
    );
    await printTask(context, task, mode === FeedbackMode.reject ? rejectionNotes(task) : []);
  },
};

/**
 * What a rejection does to the withdrawals. Without the setting, only problems from
 * the repair of a published version can have one, so the note speaks of no others.
 * The reason stays in this record. Say so while the person still has it in mind.
 */
function rejectionNotes(task: Task): string[] {
  if (!answersEarlier(task)) return [];
  const concerned = task.carry_corrections === true ? '' : 'PR の自動修正で採用した問題では、';
  return [`${concerned}この判断までの撤回も無効です。理由は担当に渡りません。${revisionNote(task)}`];
}

/** Once a version is in a pull request, its rejection also stops the revision of it. */
function revisionNote(task: Task): string {
  const { id, pr_status: status, state } = task;
  const order = `revise ${id} -note で伝えてください。`;
  if (state !== State.published || possibleActions(task).includes('revise')) {
    return `踏まえてほしいことは ${order}`;
  }
  if (status !== 'open') return '';
  return `同じ PR を直すには、-mode clear で不採用を解除し、sharing の -mode resume で引き継ぎを再開してから、${order}`;
}

export const sharing: Command = {
  usage: 'sharing ID@版 -rev N -mode stop|resume',
  async run(args, context) {
    const [ref, rest] = splitArtifact('sharing', args);
    const options = new Options();
    const revision = options.integer('rev');
    const selected = options.text('mode');
    options.parse(rest);
    const mode = sharingModes.find((known) => known === selected.value);
    if (revision.value < 1 || mode === undefined) {
      throw invalid('-rev と、-mode stop または resume を指定してください');
    }
    const { creator, service, signal } = context;
    await printTask(context, await service.sharing(ref, revision.value, mode, creator, signal));
  },
};

export const artifact: Command = {
  usage: 'artifact ID@版',
  async run(args, context) {
    const [ref, rest] = splitArtifact('artifact', args);
    new Options().parse(rest);
    const found = await context.service.artifact('', ref, context.signal);
    if (context.json) {
      printJson(context, found);
      return;
    }
    // Citations count the lines of this text. A second rendering could shift them.
    if (!found.source_text) {
      throw new ApplicationError(
        'snapshot',
        '成果の原文を表示できません。-json を付けて、保存された項目を確認してください',
      );
    }
    printLines(context, [found.source_text.replace(/\n$/, '')]);
  },
};

function journalLines(journal: Journal, { ref, diff }: Lookup): string[] {
  const { id, revision, entries, unavailable = [] } = journal;
  const lines = [row(journal.project, `r${revision}`, id), row('基準版', journal.base)];
  if (unavailable.length > 0) lines.push(`照合できなかった記録があります。${unavailable.join('、')}`);
  if (entries.length === 0) lines.push('一致する記録はありません。');
  for (const entry of entries) {
    lines.push('', heading(entry));
    if (ref !== undefined) lines.push(...conditions(journal), ...provenance(entry));
    lines.push(entry.text, ...followUps(entry));
  }
  if (journal.next) lines.push('', `次の結果は同じ検索に -offset ${journal.next} を追加してください。`);
  const first = entries.at(0);
  if (ref === undefined && first !== undefined) {
    lines.push('', row('記録を開く', `recall ${id} -ref ${first.ref}`));
  }
  if (diff === true) lines.push('', '当時の差分（確認用）', journal.diff ?? '');
  if (journal.study_trial) {
    lines.push('', row('知識案に渡す抜粋', journal.study_quote ?? ''));
    lines.push(
      '',
      row(
        `試作 ${journal.study_trial} と選んだ抜粋から知識案を依頼`,
        `learn ${id} -rev ${revision} -ref ${ref ?? ''}`,
      ),
    );
  }
  return lines;
}

function heading({ ref, title, past, excerpt, truncated }: Recollection): string {
  const marks = [
    past === true ? '（過去の版）' : '',
    excerpt === true ? '（抜粋）' : '',
    truncated === true ? '（記録時に一部省略）' : '',
  ];
  return row(ref, title) + marks.join('');
}

/** The settings of the whole task. They are fixed, except for those that still wait for a choice. */
function conditions(journal: Journal): string[] {
  const { environment = '', provisional = [] } = journal;
  const chosen = provisional.includes('environment')
    ? `未選択（仮の候補 ${environment}）`
    : environment || '指定なし';
  const mark = provisional.includes('context') ? '（仮）' : '';
  return [
    row('実行先', journal.backend, '作業環境', chosen),
    row('規約', `${journal.context}${mark}`, journal.context_digest),
    ...(journal.context_versions ?? []).map(({ name, commit }) => row(`${name}${mark}`, commit)),
  ];
}

/** What identifies the version and the environment behind one record. */
function provenance({ exit, ...entry }: Recollection): string[] {
  const lines: string[] = [];
  if (entry.image) lines.push(row('実行イメージ', entry.image));
  else if (exit !== undefined) lines.push(row('実行イメージ', 'この記録には未保存'));
  if (entry.pin_digest) lines.push(row('設定の識別値', entry.pin_digest));
  if (entry.diagnostic) lines.push(row('失敗の識別値', entry.diagnostic));
  if (entry.digest) lines.push(row('候補', entry.digest));
  lines.push(...(entry.criteria ?? []).map((criterion, i) => row(`条件 ${i + 1}`, criterion)));
  if (exit !== undefined) lines.push(row('検証', JSON.stringify(entry.command ?? []), `終了コード ${exit}`));
  return lines;
}

function followUps({ match, notes = [], actions = [] }: Recollection): string[] {
  const lines: string[] = [];
  if (match !== undefined) {
    lines.push(`検証時に他の依頼の出力と一致。原因は未確認です。recall ${match.task} -ref ${match.ref}`);
  }
  lines.push(...notes.map(({ revision, mode, reason }) => row(`追記 r${revision}`, mode, reason)));
  if (actions.length > 0) lines.push(row('追記できる操作', actions.join(' / ')));
  return lines;
}
