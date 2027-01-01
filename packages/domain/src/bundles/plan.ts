import type { BundleApproval, BundleRequest, TargetWork } from '@sacty/contracts/bundles';
import { namePattern } from '@sacty/contracts/config';
import type { Combination } from '@sacty/contracts/project';
import type { Task } from '@sacty/contracts/task';
import { validateNewInput } from '../input.js';
import { safeSource } from '../job/paths.js';
import { oneOf } from '../job/shape.js';
import { validateBrief, isBrief } from '../policy/brief.js';
import { dictionary, integer, list, shape, text } from '../policy/shape.js';
import { short } from '../policy/text.js';

const targetShape = shape<TargetWork>(
  { target: text, role: oneOf('change', 'reference') },
  { environment: text, after: list(text) },
);
export const requestShape = shape<BundleRequest>(
  { project: text, title: text, request: text, targets: list(targetShape) },
  { backend: text, preview: text, ticket: text },
);
export const approvalShape = shape<BundleApproval>(
  { revision: integer, brief: isBrief, order: list(text) },
  { answer: text, revisions: dictionary(isBrief) },
);

export function membersInOrder(targets: TargetWork[]): string[] {
  const changes = targets.filter((t) => t.role === 'change');
  const remaining = new Set(changes.map((item) => item.target));
  const ordered: string[] = [];
  if (!changes.length) throw new Error('変更する対象を選んでください');
  while (remaining.size) {
    const next = changes.find(
      (t) => remaining.has(t.target) && t.after?.every((name) => ordered.includes(name)) !== false,
    );
    if (!next) throw new Error('作業の依存先は変更対象から選び、循環しない順序を指定してください');
    ordered.push(next.target);
    remaining.delete(next.target);
  }
  return ordered;
}

export function parseBundle(value: unknown): BundleRequest {
  if (!requestShape(value) || !value.request.trim() || !value.title.trim())
    throw new Error('プロジェクト、依頼名、本文、対象を指定してください');
  const { targets, ticket, ...common } = value;
  validateNewInput(common);
  if (ticket !== undefined && !/^[a-zA-Z0-9_.:-]{1,160}$/.test(ticket))
    throw new Error('課題の受付番号が不正です');
  const names = new Set<string>();
  for (const entry of targets) {
    const { target, role, after = [], environment } = entry;
    if (
      !namePattern.test(target) ||
      !safeSource(target + '/item') ||
      names.has(target.toLowerCase()) ||
      new Set(after).size !== after.length
    )
      throw new Error('対象を重複させず、有効な名前で指定してください');
    if (role === 'reference' && (after.length || environment !== undefined))
      throw new Error('参照のみの対象には、実装環境や依存先を指定できません');
    if (environment !== undefined && !namePattern.test(environment)) throw new Error('作業環境名が不正です');
    names.add(target.toLowerCase());
  }
  membersInOrder(targets as TargetWork[]);
  return structuredClone(value) as BundleRequest;
}

export function approvePlan(value: unknown, parent: Task, children: Task[]): BundleApproval {
  if (!approvalShape(value) || !parent.bundle || !parent.brief)
    throw new Error('承認対象の提案を確認してください');
  validateBrief(value.brief, parent.input.criteria);
  const { brief, answer, order } = value as BundleApproval;
  if (brief.question !== parent.brief.question || brief.parallel || brief.approach.length !== 3)
    throw new Error('契約の変更、互換性、適用手順を各1件にまとめ、元の質問は残してください');
  if (answer !== undefined && !short(answer, 800)) throw new Error('回答は800文字以内の1行で指定してください');
  if (!answer?.trim() && [parent, ...children].some((task) => task.brief?.question))
    throw new Error('残っている確認事項に回答してください');
  for (const [target, revision] of Object.entries(value.revisions ?? {})) {
    const task = children.find((t) => t.input.target === target && t.member?.role === 'change');
    if (!task?.brief || revision.question !== task.brief.question || revision.parallel)
      throw new Error('変更対象の提案だけを編集し、元の確認事項を残してください');
    validateBrief(revision, task.input.criteria);
  }
  const names = membersInOrder(parent.bundle.members);
  if (order.length !== names.length || !names.every((name) => order.includes(name)))
    throw new Error('すべての変更対象を適用する順に一度ずつ並べてください');
  return structuredClone(value) as BundleApproval;
}

export function selectedTests(targets: TargetWork[], tests: Record<string, Combination> = {}) {
  const selected = new Set(targets.map((t) => t.target));
  return Object.fromEntries(
    Object.entries(tests).filter(([, entry]) => entry.targets.every((name) => selected.has(name))),
  );
}

/** Pairwise checks may cover a chain. Independent green builds do not prove compatibility. */
export function coverage(targets: TargetWork[], tests: Record<string, Combination>): string | undefined {
  const changes = membersInOrder(targets);
  const seen = new Set(changes.slice(0, 1));
  const required = Object.values(tests).filter((t) => t.required);
  for (let last = 0; seen.size > last;) {
    last = seen.size;
    for (const t of required)
      if (t.targets.some((name) => seen.has(name))) for (const name of t.targets) seen.add(name);
  }
  if (seen.size < 2 || changes.some((name) => !seen.has(name)))
    return '変更対象を結ぶ必須の組み合わせ検証がありません。repositories.yaml の combinations に登録してください';
  return undefined;
}
