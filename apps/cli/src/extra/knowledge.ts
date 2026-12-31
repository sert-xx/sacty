import { newId } from '@sacty/contracts/digest';
import type { KnowledgePreview } from '@sacty/contracts/task';

import { invalid, Options, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { creatorLabel, printJson, printLines, printTask, row } from './output.js';

/** The limit of an edited document, in bytes. */
const maxDocument = 48 * 1024;

export const learn: Command = {
  usage: 'learn ID -rev N -ref 原典番号 [-note 補足] [-key 再送キー]',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const ref = options.text('ref');
    const note = options.text('note');
    // Without a key of their own, two requests of a person are two tasks.
    const key = options.text('key', newId());
    options.parse(rest);
    if (revision.value < 1 || ref.value === '') throw invalid('-rev と -ref を指定してください');
    if (key.value.trim() === '') {
      throw invalid('-key には再送を見分ける文字列を指定してください。新しい依頼なら省略できます');
    }
    const task = await context.service.learn(
      id,
      { revision: revision.value, ref: ref.value, note: note.value || undefined },
      key.value,
      context.creator,
      context.signal,
    );
    // A repeated key returns the existing task, so the record names its creator.
    await printTask(context, task, task.created_by ? [row('作成者', creatorLabel(task.created_by))] : []);
  },
};

export const knowledge: Command = {
  usage: [
    'knowledge 知識案ID -rev N -layer 層 -name 名前 [-preview 確認値]',
    'knowledge ID -rev N -ref 原典 -when 場面 -rule 決定 -layer 層 -name 名前 [-preview 確認値]',
  ].join('\n'),
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const layer = options.text('layer');
    const name = options.text('name');
    const ref = options.text('ref');
    const when = options.text('when');
    const rule = options.text('rule');
    const preview = options.text('preview');
    options.parse(rest);
    if (revision.value < 1 || layer.value === '' || name.value === '') {
      throw invalid('-rev、-layer、-name を指定してください');
    }
    const result = await context.service.proposeKnowledge(
      id,
      {
        revision: revision.value,
        layer: layer.value,
        name: name.value,
        ref: ref.value || undefined,
        when: when.value || undefined,
        rule: rule.value || undefined,
        preview: preview.value || undefined,
      },
      context.creator,
      context.signal,
    );
    if (context.json) printJson(context, result);
    else printLines(context, result.url ? [row('提案先', result.url)] : previewLines(result));
  },
};

export const contextEdit: Command = {
  usage:
    'context-edit -name NAME -layer ID -commit SHA -file PATH [-issue N] [-preview HASH]\n変更後の原文を標準入力から渡します。-preview を付けない場合は確認だけを行います。',
  async run(args, context) {
    const options = new Options();
    const profile = options.text('name');
    const issue = options.integer('issue');
    const layer = options.text('layer');
    const commit = options.text('commit');
    const file = options.text('file');
    const preview = options.text('preview');
    options.parse(args);
    // Check them first. Reading would otherwise wait for a person who has nothing to type.
    if ([profile, layer, commit, file].some(({ value }) => value === '')) {
      throw invalid('-name、-layer、-commit、-file を指定し、変更後の原文を標準入力から渡してください');
    }
    const text = await context.read();
    if (Buffer.byteLength(text) > maxDocument) {
      throw invalid('変更後の原文は 48 KiB 以内で指定してください');
    }
    const change = await context.service.editContext(
      {
        profile: profile.value,
        issue: issue.value || undefined,
        layer: layer.value,
        commit: commit.value,
        file: file.value,
        text,
        preview: preview.value || undefined,
      },
      context.signal,
    );
    // Always JSON. The next call has to repeat the exact preview.
    printJson(context, change);
  },
};

function previewLines(result: KnowledgePreview): string[] {
  const lines =
    result.project === undefined
      ? ['知識案の依頼全文（確認用）', result.assignment, '']
      : [
          '決定の原文（確認用。Git に自動転記しません）',
          result.assignment,
          '',
          row('適用するプロジェクト', result.project),
          row('受付時の版', result.origin_commit ?? ''),
          'Git を閲覧できる人は全員、提案内容を読めます。機密情報を含めないでください。',
        ];
  lines.push(
    row(`提案 ${result.edition}`, `出典 ${result.source} ${result.ref}`),
    row('送信先', result.repository, result.branch, result.path),
    row('基準', result.base),
    row('適用先', (result.applies ?? []).join('、')),
    ...result.evidence.map(({ fact, source, line, quote }) =>
      row('根拠', fact, `${source}:${line ?? 0}「${quote}」`),
    ),
    ...(result.assumptions ?? []).map((text) => row('前提', text)),
    ...(result.unknowns ?? []).map((text) => row('未確認', text)),
    '',
    'Git に送る差分',
    result.diff,
    `内容と共有範囲を確認し、ドラフト PR を作る場合は同じ引数に -preview ${result.preview} を追加してください。マージ後の新しい依頼で参照できます。`,
  );
  return lines;
}
