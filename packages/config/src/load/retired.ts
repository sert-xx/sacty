import type { Node } from './yaml.js';

const agentKeys = [
  'agents',
  'agent',
  'plan_agent',
  'review_agent',
  'orchestrator',
  'models',
  'model',
  'reasoning_effort',
  'max_turns',
] as const;

function child(node: Node | undefined, name: string): Node | undefined {
  return node?.kind === 'map' ? node.fields.get(name) : undefined;
}

function children(node: Node | undefined): [string, Node][] {
  return node?.kind === 'map' ? [...node.fields] : [];
}

/**
 * Explains how to replace a setting that is not supported. This looks at the
 * written names, because a blank value needs the same explanation.
 */
export function rejectRetired(root: Node): void {
  if (child(root, 'registration') !== undefined) {
    throw new Error(
      'registration は廃止しました。この項目を削除し、使うプロジェクトを projects に指定してください',
    );
  }
  const places: [string, Node | undefined][] = [
    ['', root],
    ['defaults.', child(root, 'defaults')],
    ...children(child(root, 'providers')).map(([name, node]): [string, Node] => [
      `providers.${name.slice(0, 63)}.`,
      node,
    ]),
  ];
  for (const [prefix, node] of places) {
    const key = agentKeys.find((name) => child(node, name) !== undefined);
    if (key !== undefined) {
      throw new Error(
        `${prefix}${key} は指定できません。担当とモデルは providers の接続先から自動で決まります。この項目を削除してください。統括を使わない場合だけ defaults.orchestration: false を指定します`,
      );
    }
  }
  for (const [name, node] of children(child(root, 'environments'))) {
    if (child(node, 'build') !== undefined) {
      throw new Error(
        `environments.${name.slice(0, 63)}.build は廃止しました。タスクの実行時にイメージは構築しません。依存を導入したイメージを事前に構築して image に指定し、build を削除してください`,
      );
    }
  }
}
