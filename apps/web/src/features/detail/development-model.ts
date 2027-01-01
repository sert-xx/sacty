import { read, say, text, type Text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type {
  ChangedCondition,
  DevelopmentConditions,
  DevelopmentPreview,
  Detail,
  ProjectPreview,
} from '@/lib/types';
import type { Fact } from './model';

const labels: Record<ChangedCondition, Text> = {
  target: text('作業対象', 'Repository'),
  base: text('対象のコード', 'Base code'),
  context: text('プロジェクト定義・規約', 'Project definition or guidance'),
  scope: text('作業範囲', 'Scope'),
  environment: text('作業環境', 'Environment'),
  checks: text('検証', 'Verification'),
  publication: text('差分の確認先', 'Review destination'),
  recipients: text('AI の送信先', 'AI recipients'),
  settings: text('実行条件', 'Execution settings'),
};

export function changesForReview(fields: ChangedCondition[]): string {
  return fields.map((field) => read(labels[field])).join(say('、', ', '));
}

/** Summarize known diagnostic labels only. The server supplies the decision and the original explanation. */
export function restrictionSummary(diagnostic: string): string {
  const tools = /この工程に必要な道具（((?:Edit|Glob|Grep)(?:、(?:Edit|Glob|Grep))*)）が禁止されています/u.exec(
    diagnostic,
  )?.[1];
  if (tools)
    return say(
      `Claude Code に必要な ${tools} が禁止されています。Git の規約を直し、作業条件を再確認してください。`,
      `Claude Code needs ${tools.replaceAll('、', ', ')}. Update the rules in Git, then recheck the working conditions.`,
    );
  return say(
    'Git の規約を見直し、作業条件を再確認してください。',
    'Review the rules in Git, then recheck the working conditions.',
  );
}

/** Explain the next action without promising that a blocked plan can be approved. */
export function previewHint(
  { conditions, previous, changed, reread }: DevelopmentPreview,
  stopped: boolean,
): string {
  if (conditions.implementation_stop)
    return say(
      '提案は確認できますが、今の条件では承認はできません。',
      'You can review the plan, but you cannot approve it under these conditions.',
    );
  if (previous && !changed.length)
    return stopped
      ? say(
          '同じ条件で続けるには「この工程を再試行」を選びます。',
          'Choose “Retry this step” to continue under the same conditions.',
        )
      : say('このまま提案を確認できます。', 'You can continue reviewing the current plan.');
  if (conditions.kind === 'inspect')
    return say(
      '確認すると、登録された点検だけを実行します。',
      'Confirm to run only the registered inspection.',
    );
  const action = reread
    ? say(
        'コードを読み直します。新しい提案を承認するまで実装は始まりません。',
        'We will read the code again. Implementation waits for approval of the new plan.',
      )
    : say(
        'この提案を編集、差し戻し、承認できるようになります。',
        'You can then edit the plan, request changes, or approve it.',
      );
  return previous?.implementation_stop
    ? say(
        `規約による実装の保留は解消されます。${action}`,
        `The restriction preventing implementation will be lifted. ${action}`,
      )
    : action;
}

export function workConditions(item: DevelopmentConditions): Fact[] {
  const inspection = item.kind === 'inspect';
  const sources = item.source_paths?.join(', ') || say('リポジトリ全体', 'Entire repository');
  const edits = inspection
    ? say('変更なし', 'No changes')
    : item.allowed_paths?.join(', ') || say('読み取れる範囲', 'Within the readable scope');
  const destination = inspection
    ? say('外部公開なし', 'No external publishing')
    : item.draft
      ? say(
          `検証・内部レビュー後に ${item.draft} でドラフト PR を作成`,
          `Draft PR in ${item.draft} after verification and internal review`,
        )
      : say('この依頼で差分を確認', 'Review the patch here');
  const checks = [...item.checks];
  if (item.conditional)
    checks.push(
      say(
        `変更箇所に応じて追加する検証が ${item.conditional} 件あります`,
        `Additional checks based on changed paths (${item.conditional})`,
      ),
    );
  if (item.comparison) checks.push(say('変更前後の操作比較', 'Behavior comparison'));
  const rows: Fact[] = [
    [say('作業対象', 'Repository'), `${item.target} · ${item.repository}`],
    [say('基準版', 'Base revision'), `${item.branch} · ${item.base.slice(0, 12)}`],
    [say('定義の版', 'Project revision'), item.context_commit.slice(0, 12)],
    [say('読み取る範囲', 'Read scope'), sources],
    [say('変更できる範囲', 'Edit scope'), edits],
    [say('作業環境', 'Environment'), `${item.backend} / ${item.environment} · ${item.image}`],
    [inspection ? say('点検', 'Inspection') : say('検証', 'Verification'), checks.join('\n')],
    [say('成果の確認先', 'Review destination'), destination],
  ];
  if (item.recipients.length)
    rows.push([
      say('AI の送信先', 'AI recipients'),
      item.recipients.map(({ provider, auth }) => `${provider} (${auth})`).join(', '),
    ]);
  return rows;
}

/** A refresh highlights only visible changes. A hidden setting has a category but no value to print. */
export function changedConditions(before: DevelopmentConditions, after: DevelopmentConditions): Fact[] {
  const past = new Map(workConditions(before));
  const next = new Map(workConditions(after));
  const none = say('なし', 'None');
  return [...new Set([...past.keys(), ...next.keys()])]
    .filter((key) => past.get(key) !== next.get(key))
    .map((key) => [key, `${past.get(key) ?? none} → ${next.get(key) ?? none}`] as const);
}

export function workTargets(detail: Detail, project: ProjectPreview) {
  const fixed = detail.task.input.target;
  const targets = project.definition.targets;
  const options = fixed
    ? [fixed]
    : [...new Set([...Object.keys(targets), ...Object.keys(project.faults ?? {})])];
  return options.map((name) => {
    const target = lookup(targets, name);
    const fault = lookup(project.faults ?? {}, name) ?? lookup(project.read_only ?? {}, name);
    const inspections = lookup(project.features ?? {}, name)?.inspections ?? [];
    const unavailable =
      fault?.message ??
      (!target
        ? say('この対象は現在の設定にありません', 'This repository is no longer configured')
        : detail.develop === 'inspect' && !inspections.length
          ? say('登録された点検がありません', 'No inspection is registered')
          : undefined);
    const reason = detail.task.input.issue
      ? say('依頼元の Issue と同じリポジトリです', 'Matches the original issue')
      : fixed
        ? say('この依頼で選択した対象です', 'Already selected for this task')
        : detail.develop === 'inspect'
          ? inspections.join(', ')
          : target?.allowed_paths?.length
            ? say(
                `変更範囲は ${target.allowed_paths.join(', ')}`,
                `Editable paths · ${target.allowed_paths.join(', ')}`,
              )
            : say(
                `対象範囲は ${target?.source_paths?.join(', ') ?? 'リポジトリ全体'}`,
                `Scope · ${target?.source_paths?.join(', ') ?? 'entire repository'}`,
              );
    return {
      name,
      repository: target?.repository,
      unavailable,
      reason,
      environments: lookup(project.environments ?? {}, name) ?? [],
    };
  });
}
