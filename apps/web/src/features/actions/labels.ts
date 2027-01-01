import { names, read, say, type Text, text } from '@/lib/locale';
import type { ActionKind, Correction, Lens, Stage, TaskMode } from '@/lib/types';
import type { ActionName } from './contract';

/** 文に埋め込むたびに、その時の言語で読む名前。単独で使うときは `String()` で文字列にする。 */
const inline = (ja: string, en: string) => ({ toString: (): string => say(ja, en) });

export const ACTION_LABELS = names<ActionName>({
  accept: text('差分を承認', 'Approve changes'),
  amend: text('条件を変更', 'Change criteria'),
  answer: text('回答する', 'Answer'),
  approve: text('提案を承認', 'Approve plan'),
  cancel: text('取り消す', 'Cancel task'),
  cleanup: text('片付けを再開', 'Resume cleanup'),
  download: text('パッチを保存', 'Save patch'),
  follow: text('この成果から依頼', 'New task from this result'),
  pause: text('一時停止', 'Pause'),
  publish: text('ドラフト PR を作成', 'Create draft PR'),
  recheck: text('追加して再検証', 'Add checks and verify again'),
  reconcile: text('公開の結果を照合', 'Verify publication'),
  redirect: text('依頼を訂正', 'Correct request'),
  replan: text('進め方を変更', 'Change approach'),
  resume: text('再開', 'Resume'),
  retry: text('この工程を再試行', 'Retry this step'),
  revise: text('修正を依頼', 'Request changes'),
});

/** 発行した PR に対する reconcile の名前。公開の結果が不明なときの照合とは、目的が違う。 */
export const SYNC_LABEL = inline('マージ状態を確認', 'Check merge status');

/** 発行した PR を開くだけのリンク。依頼にも GitHub にも何も送らない。 */
export const PULL_LINK_LABEL = inline('GitHub で PR を開く', 'Open PR on GitHub');

/** 発行済みの PR に修正を反映するときの publish の名前。別の PR を作るように見せない。 */
export const UPDATE_LABEL = inline('ドラフト PR を更新', 'Update draft PR');

/** 前の版がマージ済みのときの publish の名前。もう反映できないので、更新できるように見せない。 */
export const SETTLE_LABEL = inline('マージ済みの PR と照合', 'Compare with merged PR');

/** 発行した版のレビュー中の pause の名前。止まるのはレビューだけで、依頼と PR はそのまま残る。 */
export const STOP_REVIEW_LABEL = inline('レビューを止める', 'Stop review');

const RESULTS: Partial<Record<ActionKind, Text>> = {
  accept: text('差分を承認しました', 'Changes approved'),
  amend: text('新しい条件で確認を再開しました', 'Resumed with the new criteria'),
  answer: text('回答を保存しました', 'Answer saved'),
  approve: text('提案を承認しました', 'Plan approved'),
  cancel: text('取り消しを受け付けました', 'Cancellation accepted'),
  publish: text('ドラフト PR を確認しました', 'Draft PR confirmed'),
  recheck: text('同じ差分で再検証します', 'Verifying the same changes again'),
  reconcile: text('ドラフト PR を確認しました', 'Draft PR confirmed'),
  replan: text('残作業の見直しを依頼しました', 'Requested a review of the remaining work'),
  revise: text('修正を依頼しました', 'Changes requested'),
};

/** 操作の結果。知らせたまま言語を替えても読めるよう、対訳のまま返す。 */
export const resultText = (kind: ActionKind): Text =>
  RESULTS[kind] ?? text('操作を受け付けました', 'Action accepted');

export const resultMessage = (kind: ActionKind): string => read(resultText(kind));

/** 別の依頼を開いた後に届いた結果に、どの依頼のものかを添える。題名は訳さない。 */
export const resultOf = (title: string, message: Text): Text =>
  text(`${title}　${message.ja}`, `${title}: ${message.en}`);

// 作業環境の選択には、人が選んで進める操作がないので名前を持たない。
export const STAGES = names<Exclude<Stage, 'choose'>>({
  respond: text('相談', 'Consultation'),
  plan: text('要件・設計', 'Requirements and design'),
  replan: text('分担の見直し', 'Work reassignment'),
  implement: text('実装', 'Implementation'),
  verify: text('検証', 'Verification'),
  review: text('レビュー', 'Review'),
  observe: text('観測', 'Observation'),
  decide: text('総合判断', 'Overall decision'),
});

export const LENSES = names<Lens>({
  acceptance: text('受け入れ条件', 'Acceptance criteria'),
  scope: text('変更範囲', 'Scope of changes'),
  maintenance: text('保守性', 'Maintainability'),
});

export const BASES = names<Correction['basis']>({
  explicit: text('明示された条件', 'Stated requirement'),
  necessary: text('目的に必要な条件', 'Needed for the goal'),
  regression: text('変更前の動作', 'Behavior before the change'),
});

/** 依頼を訂正するときに選べる成果。提案の承認を省く進め方には変えられない。 */
export type Intent = Exclude<TaskMode, 'quick' | 'auto' | 'prepare'>;

/** 書きかけと一緒に残すための対訳。残した後で言語を替えても読める。 */
export const INTENT_TEXTS: Readonly<Record<Intent, Text>> = {
  ask: text('依頼文から自動で選ぶ', 'Choose automatically from the request'),
  research: text('調査のみ', 'Research only'),
  epic: text('エピックの起案', 'Epic draft'),
  'research-epic': text('調査とエピックの起案', 'Research and epic draft'),
  page: text('利用者向けページの下書き', 'User-facing page draft'),
  inspect: text('依存関係・設定の点検', 'Dependency and configuration check'),
  plan: text('開発 · 提案を先に承認', 'Development · approve the plan first'),
};

export const INTENTS = names<Intent>(INTENT_TEXTS);

/** 当てはまる文だけを続けて並べる。英語では、文の間に空白を入れる。 */
export const sentences = (...parts: (string | false | undefined)[]): string =>
  parts.filter(Boolean).join(say('', ' '));

/** 英語の件数。単数と複数で語を替える。 */
export const amount = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

export const short = (value: string | undefined): string => (value ?? '').slice(0, 8);
