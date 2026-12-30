import type { Brief } from '@/lib/types';

export const BRIEF_LIMIT = 800;

// 入力欄では箇条書きを 1 行 1 件の文字列として扱う。
export interface BriefDraft {
  goal: string;
  criteria: string;
  approach: string;
  excludes: string;
  parallel: boolean;
}

const LISTS = ['criteria', 'approach', 'excludes'] as const;

export function splitLines(value: string): string[] {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function draftOf(brief: Brief): BriefDraft {
  return {
    goal: brief.goal,
    criteria: brief.criteria.join('\n'),
    approach: brief.approach.join('\n'),
    excludes: brief.excludes.join('\n'),
    parallel: Boolean(brief.parallel),
  };
}

// 触れていない項目は原文のまま送る。何も変えていなければ undefined を返し、編集なしの承認にする。
export function editedBrief(draft: BriefDraft, original: Brief): Brief | undefined {
  const before = draftOf(original);
  const edited: Brief = { ...original };
  let changed = false;
  if (draft.parallel !== before.parallel) {
    edited.parallel = draft.parallel;
    changed = true;
  }
  if (draft.goal !== before.goal) {
    edited.goal = draft.goal.trim();
    changed = true;
  }
  for (const key of LISTS) {
    if (draft[key] === before[key]) continue;
    edited[key] = splitLines(draft[key]);
    changed = true;
  }
  return changed ? edited : undefined;
}

export function briefLength(brief: Brief): number {
  const lines = [brief.goal, brief.question, ...brief.criteria, ...brief.approach, ...brief.excludes];
  return lines.reduce((total, line) => total + [...line].length, 0);
}
