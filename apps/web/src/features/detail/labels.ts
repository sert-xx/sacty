import { names, read, type Text, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { PullPhase } from '@/lib/publication';
import type {
  BehaviorRun,
  CatalogBackend,
  Correction,
  FeedbackMode,
  Judgment,
  JudgmentResponse,
  Lens,
  OutputKind,
  Preparation,
  PullComment,
  PullFeed,
  PullReview,
  Sample,
  Stage,
  TaskState,
  Trial,
  Verdict,
} from '@/lib/types';

export type Tone = 'good' | 'active' | 'attention' | 'hold' | 'withdrawn' | 'idle';

// キーを契約の値にそろえ、値が増えたときに表示名の書き忘れをコンパイルで見つける。
type Names<K extends string = string> = Readonly<Record<K, string>>;
type Label = { label: string; tone: Tone };
type Labels<K extends string> = Readonly<Record<K, Label>>;

/** 名前だけを、その時の言語で読む表。色分けは言語で変わらない。 */
function labels<K extends string>(table: Readonly<Record<K, { label: Text; tone: Tone }>>): Labels<K> {
  const labeled = {} as Record<K, Label>;
  for (const key of Object.keys(table) as K[]) {
    const { label, tone } = table[key];
    labeled[key] = {
      get label() {
        return read(label);
      },
      tone,
    };
  }
  return labeled;
}

export function nameOf(names: Names, key: string | undefined, fallback = ''): string {
  return lookup(names, key) ?? fallback;
}

export const STATES = labels<TaskState>({
  coordinating: { label: text('複数対象を調整中', 'Coordinating repositories'), tone: 'active' },
  delivered: { label: text('成果あり', 'Result available'), tone: 'good' },
  queued: { label: text('待機中', 'Queued'), tone: 'idle' },
  running: { label: text('進行中', 'In progress'), tone: 'active' },
  cleaning: { label: text('結果を保存中', 'Saving results'), tone: 'active' },
  stopping: { label: text('停止処理中', 'Stopping'), tone: 'idle' },
  paused: { label: text('一時停止', 'Paused'), tone: 'hold' },
  blocked: { label: text('要対応', 'Action required'), tone: 'attention' },
  proposal: { label: text('提案を確認', 'Review plan'), tone: 'attention' },
  ready: { label: text('差分を確認', 'Review changes'), tone: 'good' },
  approved: { label: text('承認済み', 'Approved'), tone: 'good' },
  publishing: { label: text('PR 作成中', 'Creating PR'), tone: 'active' },
  published: { label: text('PR 作成済み', 'PR created'), tone: 'good' },
  canceled: { label: text('取り消し済み', 'Canceled'), tone: 'idle' },
});

/**
 * 差分の承認を GitHub の PR で行う依頼の段階。マージを確かめるまで、済んだように見せない。
 * 一覧の行では PR の作成と更新を見分けられないので、発行までの名前はどちらにも合うものにする。
 */
export const PULL_STATES = labels<PullPhase>({
  waiting: { label: text('PR への反映待ち', 'Waiting to publish to PR'), tone: 'active' },
  failed: { label: text('PR に反映できず', 'Could not publish to PR'), tone: 'attention' },
  overtaken: { label: text('修正前の版がマージ済み', 'Earlier version already merged'), tone: 'attention' },
  publishing: { label: text('PR に反映中', 'Publishing to PR'), tone: 'active' },
  unconfirmed: { label: text('公開の結果が未確認', 'Publication unconfirmed'), tone: 'attention' },
  open: { label: text('PR の確認待ち', 'Awaiting PR review'), tone: 'active' },
  changed: { label: text('PR の変更を確認', 'Check PR changes'), tone: 'attention' },
  closed: { label: text('PR は未マージで終了', 'PR closed without merging'), tone: 'hold' },
  merged: { label: text('マージ済み', 'Merged'), tone: 'good' },
  unknown: { label: text('PR の状態を確認', 'Check PR status'), tone: 'attention' },
});

/** GitHub の CI。成功しても承認にはならず、報告がないことと確認できないことを成功に見せない。 */
export const CI_STATES = labels<PullFeed['ci']>({
  none: { label: text('報告なし', 'Not reported'), tone: 'idle' },
  pending: { label: text('実行中', 'Running'), tone: 'active' },
  success: { label: text('成功', 'Passed'), tone: 'good' },
  failure: { label: text('失敗', 'Failed'), tone: 'attention' },
  unknown: { label: text('確認できず', 'Could not confirm'), tone: 'hold' },
});

/** 発行した版のレビューの段階。どれも承認ではない。 */
export const PULL_REVIEWS = labels<PullReview['phase']>({
  observing: { label: text('観点ごとに確認中', 'Checking each perspective'), tone: 'active' },
  deciding: { label: text('総合判断中', 'Making overall decision'), tone: 'active' },
  clear: { label: text('要対応の指摘なし', 'No findings that need action'), tone: 'good' },
  attention: { label: text('人の判断待ち', 'Awaiting human decision'), tone: 'attention' },
  fix: { label: text('修正候補・未反映', 'Proposed fix · not applied'), tone: 'attention' },
  incomplete: { label: text('未完了', 'Incomplete'), tone: 'hold' },
  applied: { label: text('修正を開始', 'Fix started'), tone: 'active' },
});

export const POST_KINDS = names<PullComment['kind']>({
  comment: text('コメント', 'Comment'),
  review: text('レビュー', 'Review'),
  line: text('行へのコメント', 'Line comment'),
});

/**
 * 工程ではないが、進行状況に並べる段階を含む。baseline は、実装の前に元の版で行う検証。
 * receive は、差分ができた後に人が受け取る段階。
 */
export const STAGES = names<Stage | 'baseline' | 'receive'>({
  choose: text('作業環境の選択', 'Environment selection'),
  baseline: text('変更前の検証', 'Pre-change verification'),
  respond: text('相談', 'Consultation'),
  plan: text('要件・設計', 'Requirements and design'),
  replan: text('分担の見直し', 'Work reassignment'),
  implement: text('実装', 'Implementation'),
  verify: text('検証', 'Verification'),
  review: text('レビュー', 'Review'),
  observe: text('観測', 'Observation'),
  decide: text('総合判断', 'Overall decision'),
  receive: text('受け取り', 'Receive changes'),
});

export const WORKING = names<Stage>({
  choose: text('作業環境を選んでいます', 'Choosing an environment'),
  respond: text('依頼を確認しています', 'Looking into the request'),
  plan: text('確認する内容を整理しています', 'Organizing what needs to be confirmed'),
  replan: text('残作業の順序と分担を見直しています', 'Revising the order and assignment of remaining work'),
  implement: text('実装を進めています', 'Implementing the changes'),
  verify: text('検証を進めています', 'Running verification'),
  review: text('変更を確認しています', 'Reviewing the changes'),
  observe: text('コードと条件を確認しています', 'Examining the code and criteria'),
  decide: text('検証と観測結果を照合しています', 'Comparing verification and observation results'),
});

export const LENSES = names<Lens>({
  acceptance: text('受け入れ条件', 'Acceptance criteria'),
  scope: text('変更範囲', 'Scope of changes'),
  maintenance: text('保守性', 'Maintainability'),
});

export const OBSERVERS = names<Lens>({
  acceptance: text('受け入れ条件', 'Acceptance criteria'),
  scope: text('委任範囲', 'Delegated scope'),
  maintenance: text('既存の動作', 'Existing behavior'),
});

export const VERDICTS = names<Verdict>({
  pass: text('合格', 'Passed'),
  change: text('要修正', 'Changes needed'),
  unsure: text('保留・要判断', 'On hold · decision needed'),
  needs_check: text('保留・検証の追加待ち', 'On hold · waiting for more checks'),
  pending: text('未判定', 'Not decided yet'),
});

/** 総合判断の担当がいないときの、観点ごとの助言。採否を決めないので、合格とは書かない。 */
export const ADVICE = names<Verdict>({
  pass: text('指摘なし', 'No findings'),
  change: text('修正の提案', 'Changes suggested'),
  unsure: text('保留・要判断', 'On hold · decision needed'),
  needs_check: text('保留・検証の追加待ち', 'On hold · waiting for more checks'),
  pending: text('未判定', 'Not decided yet'),
});

export const VERDICT_TONES: Readonly<Record<Verdict, Tone>> = {
  pass: 'good',
  change: 'attention',
  unsure: 'hold',
  needs_check: 'hold',
  pending: 'idle',
};

/** keep は以前の問題への回答にだけ使われる。 */
export const USES = names<Exclude<JudgmentResponse['use'], 'keep'>>({
  fix: text('修正', 'To fix'),
  dismiss: text('見送り', 'Dismissed'),
  ask: text('保留・人に確認', 'On hold · ask a person'),
});
export const EARLIER_USES = names<JudgmentResponse['use']>({
  fix: text('修正が必要', 'Fix needed'),
  keep: text('解消と判断', 'Judged resolved'),
  dismiss: text('撤回', 'Withdrawn'),
  ask: text('保留・人に確認', 'On hold · ask a person'),
});

export const BASES = names<Correction['basis']>({
  explicit: text('明示された条件', 'Stated requirement'),
  necessary: text('目的に必要な条件', 'Needed for the goal'),
  regression: text('変更前の動作', 'Behavior before the change'),
});

export const REPAIR_FROM = names<NonNullable<Judgment['repair_from']>>({
  current: text('現案', 'Current candidate'),
  previous: text('直前の候補', 'Previous candidate'),
  original: text('原版', 'Original version'),
});

export const OUTPUT_KINDS = names<OutputKind>({
  research: text('調査', 'Research'),
  epic: text('エピックの起案', 'Epic draft'),
  'research-epic': text('調査とエピックの起案', 'Research and epic draft'),
  page: text('利用者向けページの下書き', 'User-facing page draft'),
  inspect: text('依存関係・設定の点検', 'Dependency and configuration check'),
  plan: text('開発の提案', 'Development plan'),
  trial: text('試作', 'Prototype'),
});

/** 製品や方式の名前なので、どちらの言語でも同じ。 */
export const BACKENDS: Names<CatalogBackend['kind']> = {
  docker: 'Docker',
  kubernetes: 'Kubernetes',
  manager: 'Agent Manager',
  http: 'HTTP API',
};

export const BEHAVIOR_STATES = labels<NonNullable<BehaviorRun['status']>>({
  same: { label: text('一致', 'Same'), tone: 'active' },
  different: { label: text('変化あり', 'Different'), tone: 'active' },
  unknown: { label: text('確認できず', 'Could not confirm'), tone: 'attention' },
  unstable_base: { label: text('原版が不安定', 'Original version unstable'), tone: 'attention' },
  skipped: { label: text('対象外', 'Not applicable'), tone: 'idle' },
  no_input: { label: text('未実施', 'Not run'), tone: 'idle' },
});

export const TRENDS = names<NonNullable<BehaviorRun['trend']>>({
  changed: text('前の候補とも異なります', 'Also differs from the previous candidate'),
  unchanged: text('前の候補と同じです', 'Same as the previous candidate'),
  returned: text('以前の結果に戻りました', 'Returned to an earlier result'),
});

export const SAMPLES = names<Exclude<Sample['status'], 'ok'>>({
  unavailable: text('実行できず', 'Could not run'),
  timeout: text('時間切れ', 'Timed out'),
  invalid: text('形式が不正', 'Invalid format'),
  unstable: text('再実行で結果が変化', 'Result changed when run again'),
});

export const TRIALS = names<Trial['status']>({
  verified: text('検証・レビュー済み', 'Verified and reviewed'),
  check_failed: text('検証不成立・レビュー前', 'Verification failed · not reviewed'),
  changes_requested: text('検証後に要修正', 'Changes needed after verification'),
});

export const NOTE_MODES = names<FeedbackMode>({
  watch: text('再発を追跡', 'Track recurrence'),
  withdraw: text('参考利用を停止', 'Stop using as reference'),
  reject: text('この版を不採用', 'Reject this version'),
  clear: text('追記を解除', 'Clear note'),
});

/** 作業環境を決めた人や仕組み。受付時の記録から示す。 */
export const SELECTIONS = names<NonNullable<Preparation['method']>>({
  requested: text('依頼した人が指定', 'Specified by the requester'),
  single: text('条件に合うものが 1 つ', 'Only one matched the criteria'),
  rule: text('登録した情報と優先順から決定', 'Determined from registered details and priority'),
  agent: text('AI が候補から選択', 'Chosen from the candidates by AI'),
});

/** 受付の後に許可や登録が変わった保留。戻れば、受付時に固定した内容から続けられる。 */
export const REFUSALS = names<string>({
  revoked: text(
    '受付時の許可が、今の設定にありません',
    'The permission in place when this task was accepted is not in the current settings',
  ),
  unregistered: text('このプロジェクトの登録を使えません', 'The registration for this project cannot be used'),
  moved: text(
    'このプロジェクトの登録先が変わっています',
    'The registered location for this project has changed',
  ),
  forbidden: text('今の設定では許可されていない内容です', 'The current settings do not allow this'),
});

/** 担当の AI を使えない保留。auth と limit は、別の担当に引き継がずに止めたもの。 */
export const AGENT_STOPS = names<string>({
  providers_unavailable: text('使える AI がないため止めました', 'Stopped because no AI is available'),
  provider_auth: text('AI の認証を直す必要があります', 'AI authentication needs to be fixed'),
  auth: text('AI の認証を直す必要があります', 'AI authentication needs to be fixed'),
  provider_quota: text('AI の利用上限で止まりました', 'Stopped at the AI usage limit'),
  limit: text('AI の利用上限で止まりました', 'Stopped at the AI usage limit'),
  provider_model: text('指定した AI のモデルを使えません', 'The specified AI model cannot be used'),
  provider_missing: text('AI の CLI が実行環境にありません', 'The AI CLI is not in the runtime environment'),
  unexpected_model: text(
    '指定と違うモデルが使われたため止めました',
    'Stopped because a model other than the one specified was used',
  ),
});

/**
 * 出来事の種類と、止めた理由の名前。日本語の「〜を確認」には、確認を終えた記録と、確認が要る問題がある。
 * 問題の方は、英語で済んだことに見えないよう needs checking と書く。
 */
export const EVENTS = names<string>({
  created: text('依頼を登録', 'Task created'),
  proposal: text('提案が完成', 'Plan completed'),
  approve: text('提案を承認', 'Plan approved'),
  revise: text('修正を依頼', 'Changes requested'),
  replan: text('進め方の変更を依頼', 'Change of approach requested'),
  dependency: text('作業の依存関係を確認', 'Work dependency identified'),
  scheduled: text('分担を見直し', 'Work assignment revised'),
  checkpoint: text('途中成果を保存', 'Interim result saved'),
  planning_question: text('回答を待っています', 'Waiting for an answer'),
  amend: text('条件を変更', 'Criteria changed'),
  candidate: text('変更を保存', 'Changes saved'),
  part: text('担当分を保存', 'Assigned part saved'),
  observed: text('観測を受領', 'Observation received'),
  overlap: text('検証中に観測を開始', 'Observation started during verification'),
  observation_unavailable: text('一部の観測を保留', 'Some observations on hold'),
  amend_unchanged: text('条件の変更に返答（差分は変更なし）', 'Replied to new criteria (diff unchanged)'),
  revise_unchanged: text('指摘に返答（差分は変更なし）', 'Replied to requested changes (diff unchanged)'),
  retry_observer: text('観測を再取得', 'Observation requested again'),
  operation: text('比較する操作を検討', 'Operation for comparison considered'),
  operation_unavailable: text('操作の提案を取得できず', 'Could not get a proposed operation'),
  measured_base: text('原版で操作を実行', 'Operation run on the original version'),
  measured: text('候補で操作を実行', 'Operation run on the candidate'),
  verified: text('検証に合格', 'Verification passed'),
  review: text('レビュー結果', 'Review result'),
  ready: text('差分の確認待ち', 'Changes awaiting review'),
  feedback: text('記録に追記', 'Note added to the record'),
  knowledge_pr: text('知識の改善を提案', 'Knowledge improvement proposed'),
  rework: text('自動修正', 'Automatic fix'),
  needs_check: text('検証の追加待ち', 'Waiting for more checks'),
  recheck: text('検証を追加', 'Checks added'),
  apply_amendment: text('訂正を反映', 'Correction applied'),
  rework_limit: text('自動修正を停止', 'Automatic fixes stopped'),
  unsure: text('判断を保留', 'Decision on hold'),
  answer: text('回答を受領', 'Answer received'),
  accept: text('差分を承認', 'Changes approved'),
  publishing: text('公開先を確認', 'Checking the publication destination'),
  // 最初の作成でも、修正した版での更新でも残る。
  published: text('PR に反映', 'Published to PR'),
  publish_failed: text('公開を保留', 'Publication on hold'),
  publish_unconfirmed: text('公開の結果が未確認', 'Publication unconfirmed'),
  pr_checked: text('PR の状態を照合', 'PR status checked'),
  // 次の 4 つは自動の確認で残る。操作した人はいない。
  pr_watched: text('PR の状態を自動で確認', 'PR status checked automatically'),
  pr_watch_failed: text('PR の自動確認に失敗', 'Automatic PR check failed'),
  pr_watch_recovered: text('PR の自動確認が回復', 'Automatic PR check recovered'),
  pr_feed: text('PR の投稿と CI を取得', 'PR posts and CI retrieved'),
  pr_review: text('PR のレビューを開始', 'PR review started'),
  pull_review: text('PR のレビュー結果', 'PR review result'),
  pr_attention: text('PR の確認を人に引き継ぎ', 'PR handed over to a person to check'),
  merged: text('PR のマージを確認', 'PR merge confirmed'),
  page_pending: text('ページの反映を開始', 'Page publication started'),
  page_unconfirmed: text('ページの反映結果が未確認', 'Page publication unconfirmed'),
  page_not_applied: text('ページは未反映', 'Page not published'),
  page_verified: text('ページの反映を照合', 'Page publication verified'),
  page_released: text('ページの保留を解除', 'Page hold released'),
  cancel: text('取り消し', 'Canceled'),
  pause: text('一時停止', 'Paused'),
  resume: text('処理を再開', 'Processing resumed'),
  retry: text('再試行', 'Retried'),
  retry_output: text('出力を再取得', 'Output requested again'),
  unmet: text('未実施の作業を報告', 'Unfinished work reported'),
  selected: text('作業環境を選択', 'Environment selected'),
  selection_missing: text('作業環境を決められず', 'Could not choose an environment'),
  base_image: text('基本の作業環境を固定', 'Base environment pinned'),
  environment_ready: text('作業環境を固定', 'Environment pinned'),
  baseline_start: text('変更前の検証を開始', 'Pre-change verification started'),
  baseline_reused: text('変更前の検証を再利用', 'Pre-change verification reused'),
  environment: text('作業環境を確認', 'Environment needs checking'),
  revoked: text('許可の取り消しで保留', 'On hold: permission revoked'),
  unregistered: text('プロジェクトの登録を使えず保留', 'On hold: project registration cannot be used'),
  moved: text('プロジェクトの登録先が変わり保留', 'On hold: registered project location changed'),
  forbidden: text('許可されていないため保留', 'On hold: not allowed'),
  reconnecting: text('再接続', 'Reconnecting'),
  cleanup_blocked: text('片付けを保留', 'Cleanup on hold'),
  cleanup: text('片付けを再開', 'Cleanup resumed'),
  snapshot: text('保存済みの入力を確認', 'Saved input needs checking'),
  backend: text('実行先を確認', 'Backend needs checking'),
  check_io: text('検証結果が未確定', 'Verification result not settled'),
  check_start: text('検証コマンドを確認', 'Verification command needs checking'),
  invalid_output: text('応答の形式を確認', 'Response format needs checking'),
  request: text('工程の入力を確認', 'Step input needs checking'),
  auth: text('認証を確認', 'Authentication needs checking'),
  limit: text('利用上限に到達', 'Usage limit reached'),
  handover: text('担当を切り替え', 'Switched to another agent'),
  review_refreshed: text('最新の差分と返信を照合', 'Checked the latest diff and replies'),
  repair_confirmed: text('作業ブランチへの追記を確認', 'Confirmed the change to the working branch'),
  operation_created: text('外部作業を受付', 'External action requested'),
  operation_inspected: text('変更前の版を確認', 'Checked the prior version'),
  operation_question: text('変更値の指定待ち', 'Waiting for the new value'),
  operation_directed: text('指示から変更値を確認', 'Verified the requested value'),
  operation_sending: text('送信前の記録を保存', 'Saved intent before dispatch'),
  operation_conflict: text('対象の変更を検出', 'Concurrent edit detected'),
  operation_pending: text('反映を保留', 'Write not yet confirmed'),
  operation_applied: text('更新を確認', 'Verified update'),
  operation_matched: text('現在値が一致', 'Current value matches'),
  operation_read: text('読み取り完了', 'Value read'),
  operation_suggested: text('変更案を保存', 'Draft saved'),
  operation_unchanged: text('変更不要', 'No change needed'),
  operation_replace: text('更新内容を指定', 'Specified the change'),
  operation_abandoned: text('反映不明のまま終了', 'Closed without confirmation'),
  operation_cancel: text('外部作業を取消', 'Action canceled'),
  operation_retry: text('再試行の記録', 'Retry status'),
  operation_reconcile: text('反映を再照合', 'Checked write status'),
  operation_recheck: text('版を再確認', 'Rechecked version'),
  reassigned: text('担当の変更を指定', 'Agent change requested'),
  providers_unavailable: text('使える AI がなく保留', 'On hold: no AI available'),
  provider_auth: text('認証を使えず', 'Authentication unavailable'),
  provider_quota: text('利用上限に到達', 'Usage limit reached'),
  provider_model: text('指定のモデルを使えず', 'Specified model unavailable'),
  provider_missing: text('CLI が見つからず', 'CLI not found'),
  unexpected_model: text('指定と違うモデルを使用', 'Used a model other than the one specified'),
  cli: text('CLI が失敗', 'CLI failed'),
  process: text('CLI を実行できず', 'Could not run the CLI'),
  output_limit: text('出力の上限で停止', 'Stopped at the output limit'),
  too_large: text('結果が大きく保存できず', 'Result too large to save'),
  deadline: text('期限切れ', 'Deadline exceeded'),
  scope: text('変更範囲を確認', 'Scope of changes needs checking'),
  unchanged: text('変更なし', 'No changes'),
  lost: text('実行環境を確認', 'Runtime environment needs checking'),
  timeout: text('時間切れ', 'Timed out'),
  turn_limit: text('ターン上限で停止', 'Stopped at the turn limit'),
  redirect: text('依頼を訂正', 'Request corrected'),
  delivered: text('成果を保存', 'Result saved'),
  sharing: text('成果の引き継ぎを変更', 'Result sharing changed'),
  inspect: text('登録した検査で点検', 'Inspection with registered checks'),
  inspected: text('点検の結果', 'Inspection result'),
  inspection_context: text('点検の結果を渡す範囲を決定', 'Decided which inspection results to pass on'),
  inspection_unavailable: text('点検を実行できず', 'Could not run the inspection'),
  baseline: text('変更前の検証に合格', 'Pre-change verification passed'),
  'baseline-failure': text('変更前の検証に失敗あり', 'Pre-change verification has failures'),
  rotate: text('作業環境を作り直し', 'Recreating the environment'),
  reference: text('参照する成果を確認', 'Referenced results need checking'),
  usage: text('使用量を記録できず', 'Could not record usage'),
  usage_totals: text('使用量の内訳なしで続行', 'Continued without a usage breakdown'),
});

/**
 * うまく進んだときに毎回残る定型の記録。主な出来事では省き、すべての実行記録で示す。
 * 保留、警告、担当の切替を伝えることのある種類と、知らない種類は、ここに入れない。
 */
export const TECHNICAL_EVENTS: readonly string[] = [
  'reserved',
  'prepared',
  'workspace',
  'selection_workspace',
  'dispatch',
  'started',
  'running',
  'overlap',
  'retained',
  'cleaned',
];
