import type { ChangedCondition, DevelopmentConditions, DevelopmentPreview } from '@sacty/contracts/task';

import { invalid, Options, splitTask } from './arguments.js';
import type { Command } from './command.js';
import { printJson, printLines, printTask, row } from './output.js';

const names: Record<ChangedCondition, string> = {
  target: '作業対象',
  base: 'コードの基準版',
  context: 'Git の定義・規約',
  scope: '対象範囲',
  environment: '作業環境',
  checks: '検証',
  publication: '公開先',
  recipients: 'AI の送信先',
  settings: '実行条件',
};

export const develop: Command = {
  usage: 'develop ID -rev N [-target NAME] [-environment NAME] [-backend NAME] [-preview 確認値]',
  async run(args, context) {
    const [id, rest] = splitTask(args);
    const options = new Options();
    const revision = options.integer('rev');
    const target = options.text('target');
    const environment = options.text('environment');
    const backend = options.text('backend');
    const preview = options.text('preview');
    options.parse(rest);
    if (revision.value < 1) throw invalid('作業条件を確認する依頼の -rev を指定してください');
    const result = await context.service.develop(
      id,
      {
        revision: revision.value,
        target: target.value || undefined,
        environment: environment.value || undefined,
        backend: backend.value || undefined,
        preview: preview.value || undefined,
      },
      context.creator,
      context.signal,
    );
    if (context.json) return printJson(context, result);
    if (result.kind === 'prepared') return printTask(context, result.task);
    const { conditions, changed } = result;
    const confirm = [
      `develop ${id} -rev ${result.revision}`,
      `-target ${conditions.target}`,
      `-backend ${conditions.backend}`,
      `-environment ${conditions.environment}`,
      `-preview ${result.preview}`,
    ];
    printLines(context, [
      ...conditionLines(conditions, result.previous),
      ...(changed.length
        ? [row('変更点', changed.map((name) => names[name]).join('、'))]
        : ['現在の作業条件に変更はありません。']),
      nextStep(result),
      ...(changed.length ? [row('条件を確定', confirm.join(' '))] : []),
    ]);
  },
};

function nextStep({ conditions, changed, reread }: DevelopmentPreview): string {
  if (conditions.implementation_stop)
    return `${reread && changed.length ? '確認後にコードを読み直します。' : ''}規約を見直し、作業条件を再確認するまで承認はできません。`;
  if (!changed.length)
    return reread
      ? '停止した工程を同じ条件で再開するには show で状態を確かめて retry を使います。'
      : 'このまま提案を確認できます。';
  if (conditions.kind === 'inspect') return '確認すると、この対象に登録済みの点検だけを実行します。';
  return reread
    ? '確認後にコードを読み直します。新しい提案を承認するまで実装は始まりません。'
    : '提案を承認するまで実装は始まりません。未決の質問と提案は show で確認できます。';
}

export function conditionLines(value: DevelopmentConditions, previous?: DevelopmentConditions): string[] {
  const alerts = (value.notices ?? []).map((text) => row('注意', text));
  if (value.implementation_stop) alerts.unshift(row('実装の保留', value.implementation_stop));
  else if (previous?.implementation_stop) alerts.unshift('規約による実装の保留は解消されます。');
  const next = conditionRows(value);
  if (!previous) return [...alerts, ...[...next].map(([name, item]) => row(name, item))];
  const past = conditionRows(previous);
  const changes = [...new Set([...past.keys(), ...next.keys()])]
    .filter((name) => past.get(name) !== next.get(name))
    .map((name) => row(name, past.get(name) ?? 'なし', '→', next.get(name) ?? 'なし'));
  return [...alerts, ...changes];
}

function conditionRows(value: DevelopmentConditions): Map<string, string> {
  const {
    backend,
    environment,
    image,
    source_paths,
    allowed_paths,
    checks,
    conditional,
    comparison,
    draft,
    recipients,
  } = value;
  const inspect = value.kind === 'inspect';
  const lines = new Map([
    ['対象', row(value.target, value.repository, value.branch)],
    ['コードの基準版', value.base],
    ['定義の版', value.context_commit],
    ['読み取り', source_paths?.join('、') ?? 'リポジトリ全体'],
    ['変更範囲', inspect ? '変更なし' : (allowed_paths?.join('、') ?? '読み取れる範囲')],
    ['実行先', row(backend, environment, image)],
    [inspect ? '点検' : '検証', checks.join('、')],
  ]);
  if (conditional) lines.set('変更箇所により追加', row(conditional, '件'));
  if (comparison) lines.set('操作比較', 'あり');
  lines.set(
    '公開先',
    inspect ? '外部公開なし' : draft ? `検証と内部レビュー後に ${draft} へドラフト PR` : '差分をこの依頼で確認',
  );
  if (recipients.length)
    lines.set('AI の送信先', recipients.map((r) => `${r.provider} (${r.auth})`).join('、'));
  return lines;
}
