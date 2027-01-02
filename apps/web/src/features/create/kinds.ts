// 種類ごとの固定説明と、選べなくなった種類の扱い。
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { TaskMode } from '@/lib/types';
import { type Draft, modeLabels, modeNotes, type Plan, type Problem } from './draft';

export function supportsRepeat(mode: string) {
  return ['ask', 'plan', 'epic', 'research', 'inspect'].includes(mode);
}

/** 選択の前後で同じ説明を示す。対象による注意は選択肢の外に置く。 */
export function kindNote(plan: Plan, mode: TaskMode): string {
  if (!plan.registered || mode !== 'ask') return modeNotes[mode];
  return say(
    '調査・企画・下書き・点検は成果を返して終了します。開発は同じ依頼で作業条件を確認し、提案を承認すると始まります。',
    'Research, planning, drafts, and checks end when the result arrives. For development, confirm the working conditions and approve the plan on this task.',
  );
}

/** 選んでいたが今は選べない種類の名前。別の種類へ黙って替えず、選び直してもらう。 */
export function lostMode(draft: Pick<Draft, 'mode'>, plan: Plan): string {
  if (!plan.project || plan.modes.some((mode) => mode === draft.mode)) return '';
  return lookup(modeLabels, draft.mode) ?? '';
}

export function checkMode(draft: Pick<Draft, 'mode'>, plan: Plan): Problem | null {
  if (!lostMode(draft, plan)) return null;
  return {
    field: 'mode',
    // 案内を出したまま言語を切り替えても追従するよう、文は読むたびに作る。
    get message() {
      const label = lostMode(draft, plan);
      return say(
        `選んでいた「${label}」は、このプロジェクトでは今は使えません。種類を選び直してください。`,
        `The kind you chose, “${label}”, cannot be used with this project right now. Choose another kind of task.`,
      );
    },
  };
}
