import type { ActionKind, Correction, Lens, Stage, TaskMode } from '@/lib/types';
import type { ActionName } from './contract';

export const ACTION_LABELS: Record<ActionName, string> = {
  accept: '差分を承認',
  amend: '条件を変更',
  answer: '回答する',
  approve: '提案を承認',
  cancel: '取り消す',
  cleanup: '片付けを再開',
  download: 'パッチを保存',
  follow: 'この成果から依頼',
  pause: '一時停止',
  publish: 'ドラフト PR を作成',
  recheck: '追加して再検証',
  reconcile: '公開の結果を照合',
  redirect: '依頼を訂正',
  replan: '進め方を変更',
  resume: '再開',
  retry: 'この工程を再試行',
  revise: '修正を依頼',
};

/** 発行した PR に対する reconcile の名前。公開の結果が不明なときの照合とは、目的が違う。 */
export const SYNC_LABEL = 'マージ状態を確認';

/** 発行した PR を開くだけのリンク。依頼にも GitHub にも何も送らない。 */
export const PULL_LINK_LABEL = 'GitHub で PR を開く';

/** 発行済みの PR に修正を反映するときの publish の名前。別の PR を作るように見せない。 */
export const UPDATE_LABEL = 'ドラフト PR を更新';

/** 前の版がマージ済みのときの publish の名前。もう反映できないので、更新できるように見せない。 */
export const SETTLE_LABEL = 'マージ済みの PR と照合';

/** 発行した版のレビュー中の pause の名前。止まるのはレビューだけで、依頼と PR はそのまま残る。 */
export const STOP_REVIEW_LABEL = 'レビューを止める';

const RESULTS: Partial<Record<ActionKind, string>> = {
  accept: '差分を承認しました',
  amend: '新しい条件で確認を再開しました',
  answer: '回答を保存しました',
  approve: '提案を承認しました',
  cancel: '取り消しを受け付けました',
  publish: 'ドラフト PR を確認しました',
  recheck: '同じ差分で再検証します',
  reconcile: 'ドラフト PR を確認しました',
  replan: '残作業の見直しを依頼しました',
  revise: '修正を依頼しました',
};

export function resultMessage(kind: ActionKind): string {
  return RESULTS[kind] ?? '操作を受け付けました';
}

// 作業環境の選択には、人が選んで進める操作がないので名前を持たない。
export const STAGES: Record<Exclude<Stage, 'choose'>, string> = {
  respond: '相談',
  plan: '要件・設計',
  replan: '分担の見直し',
  implement: '実装',
  verify: '検証',
  review: 'レビュー',
  observe: '観測',
  decide: '総合判断',
};

export const LENSES: Record<Lens, string> = {
  acceptance: '受け入れ条件',
  scope: '変更範囲',
  maintenance: '保守性',
};

export const BASES: Record<Correction['basis'], string> = {
  explicit: '明示された条件',
  necessary: '目的に必要な条件',
  regression: '変更前の動作',
};

/** 依頼を訂正するときに選べる成果。提案の承認を省く進め方には変えられない。 */
export type Intent = Exclude<TaskMode, 'quick' | 'auto' | 'prepare'>;

export const INTENTS: Record<Intent, string> = {
  ask: '依頼文から自動で選ぶ',
  research: '調査のみ',
  epic: 'エピックの起案',
  'research-epic': '調査とエピックの起案',
  page: '利用者向けページの下書き',
  inspect: '依存関係・設定の点検',
  plan: '開発 · 提案を先に承認',
};

export const short = (value: string | undefined): string => (value ?? '').slice(0, 8);
