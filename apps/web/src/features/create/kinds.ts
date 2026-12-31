// 種類の選択。よく使うものを先に並べ、ほかは指定したい人だけが選ぶ。
import { lookup } from '@/lib/lookup';
import type { TaskMode } from '@/lib/types';
import { type Draft, modeLabels, modeNote, modeNotes, type Plan, type Problem } from './draft';

export interface Kinds {
  main: TaskMode[];
  /** 「ほかの種類」を選んだときに並べるもの。なければ空。 */
  others: TaskMode[];
}

/** 今選べる種類だけを分ける。残りが 1 つなら、もう一段の選択を挟まない。 */
export function kindsOf({ modes }: Pick<Plan, 'modes'>): Kinds {
  const main = modes.filter((mode, index) => index === 0 || mode === 'plan');
  const others = modes.filter((mode) => !main.includes(mode));
  return others.length > 1 ? { main, others } : { main: modes, others: [] };
}

/** 選ぶ前に見せる説明。選んでいる種類では、作業対象まで踏まえた説明にする。 */
export function kindNote(plan: Plan, mode: TaskMode): string {
  if (mode === plan.mode || !plan.registered) return modeNote({ ...plan, mode });
  if (mode !== 'ask') return modeNotes[mode];
  return '調査・企画・下書き・点検は成果を返して終了します。開発は提案までで終わり、始めるには新しい依頼が必要です。';
}

const examples: [TaskMode, string][] = [
  ['research', '調査だけ'],
  ['epic', '企画の下書き'],
  ['quick', '直接実装'],
  ['prepare', '作業環境の確認'],
];

export function othersNote({ others }: Kinds): string {
  const names = examples.filter(([mode]) => others.includes(mode)).map(([, name]) => name);
  return `${names.join('、')}などを指定します。`;
}

/** 選んでいたが今は選べない種類の名前。別の種類へ黙って替えず、選び直してもらう。 */
export function lostMode(draft: Pick<Draft, 'mode'>, plan: Plan): string {
  if (!plan.project || plan.modes.some((mode) => mode === draft.mode)) return '';
  return lookup(modeLabels, draft.mode) ?? '';
}

export function checkMode(draft: Pick<Draft, 'mode'>, plan: Plan): Problem | null {
  const label = lostMode(draft, plan);
  if (!label) return null;
  return {
    field: 'mode',
    message: `選んでいた「${label}」は、このプロジェクトでは今は使えません。種類を選び直してください。`,
  };
}
