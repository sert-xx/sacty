import { skillProject } from '@sacty/config/context';
import type { ContextVersion } from '@sacty/contracts/config';
import type { ContextMaterial, DecisionChanges } from '@sacty/contracts/task';

import { row } from '../extra/output.js';

/** The versions and the decisions that were fixed for a task at intake. */
export function guidanceLines({ digest, stages, versions }: ContextMaterial): string[] {
  const lines = [row('依頼に固定した規約', digest), ...versions.flatMap(versionLines)];
  // The same decision can apply to several stages.
  const decisions = new Map<string, string>();
  for (const stage of Object.values(stages)) {
    for (const item of Object.values(stage?.knowledge ?? {})) {
      if (skillProject(item) !== undefined) decisions.set(item.source, item.text);
    }
  }
  if (decisions.size === 0) return [...lines, 'この版にプロジェクトの決定はありません。'];
  lines.push('参照できるプロジェクトの決定です。個々の判断に使用したかは示しません。');
  const sorted = [...decisions].sort(([a], [b]) => (a < b ? -1 : 1));
  return [...lines, ...sorted.flatMap(([source, text]) => ['', source, text])];
}

export function changeLines({ added = [], changed = [], removed = [] }: DecisionChanges): string[] {
  if (added.length + changed.length + removed.length === 0) {
    return ['受付時と現在の設定で参照できるプロジェクトの決定に差はありません。'];
  }
  return [
    'この依頼は受付時の版を維持します。必要に応じて条件を訂正するか、新しく依頼してください。',
    ...changed.map((source) => row('変更', source)),
    ...removed.map((source) => row('現在は対象外', source)),
    ...added.map((source) => row('追加', source)),
  ];
}

function versionLines(version: ContextVersion): string[] {
  const { name, github, directory, stage, ref, commit } = version;
  const place = [github, directory].filter((part) => part).join('/');
  const scope = `適用先は${stage === undefined ? '全工程' : `${stage} のみ`}`;
  return [
    place === '' ? row(`層 ${name}`, scope) : row(`層 ${name}`, place, scope),
    row('  Git の版', ref === '' || ref === commit ? commit : `${ref} → ${commit}`),
  ];
}
