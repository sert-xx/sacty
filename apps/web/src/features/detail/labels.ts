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
type Labels<K extends string> = Readonly<Record<K, { label: string; tone: Tone }>>;

export function nameOf(names: Names, key: string | undefined, fallback = ''): string {
  return lookup(names, key) ?? fallback;
}

export const STATES: Labels<TaskState> = {
  delivered: { label: '成果あり', tone: 'good' },
  queued: { label: '待機中', tone: 'idle' },
  running: { label: '進行中', tone: 'active' },
  cleaning: { label: '結果を保存中', tone: 'active' },
  stopping: { label: '停止処理中', tone: 'idle' },
  paused: { label: '一時停止', tone: 'hold' },
  blocked: { label: '要対応', tone: 'attention' },
  proposal: { label: '提案を確認', tone: 'attention' },
  ready: { label: '差分を確認', tone: 'good' },
  approved: { label: '承認済み', tone: 'good' },
  publishing: { label: 'PR 作成中', tone: 'active' },
  published: { label: 'PR 作成済み', tone: 'good' },
  canceled: { label: '取り消し済み', tone: 'idle' },
};

/**
 * 差分の承認を GitHub の PR で行う依頼の段階。マージを確かめるまで、済んだように見せない。
 * 一覧の行では PR の作成と更新を見分けられないので、発行までの名前はどちらにも合うものにする。
 */
export const PULL_STATES: Labels<PullPhase> = {
  waiting: { label: 'PR への反映待ち', tone: 'active' },
  failed: { label: 'PR に反映できず', tone: 'attention' },
  overtaken: { label: '修正前の版がマージ済み', tone: 'attention' },
  publishing: { label: 'PR に反映中', tone: 'active' },
  unconfirmed: { label: '公開の結果が未確認', tone: 'attention' },
  open: { label: 'PR の確認待ち', tone: 'active' },
  changed: { label: 'PR の変更を確認', tone: 'attention' },
  closed: { label: 'PR は未マージで終了', tone: 'hold' },
  merged: { label: 'マージ済み', tone: 'good' },
  unknown: { label: 'PR の状態を確認', tone: 'attention' },
};

/** GitHub の CI。成功しても承認にはならず、報告がないことと確認できないことを成功に見せない。 */
export const CI_STATES: Labels<PullFeed['ci']> = {
  none: { label: '報告なし', tone: 'idle' },
  pending: { label: '実行中', tone: 'active' },
  success: { label: '成功', tone: 'good' },
  failure: { label: '失敗', tone: 'attention' },
  unknown: { label: '確認できず', tone: 'hold' },
};

/** 発行した版のレビューの段階。どれも承認ではない。 */
export const PULL_REVIEWS: Labels<PullReview['phase']> = {
  observing: { label: '観点ごとに確認中', tone: 'active' },
  deciding: { label: '総合判断中', tone: 'active' },
  clear: { label: '要対応の指摘なし', tone: 'good' },
  attention: { label: '人の判断待ち', tone: 'attention' },
  fix: { label: '修正候補・未反映', tone: 'attention' },
  incomplete: { label: '未完了', tone: 'hold' },
  applied: { label: '修正を開始', tone: 'active' },
};

export const POST_KINDS: Names<PullComment['kind']> = {
  comment: 'コメント',
  review: 'レビュー',
  line: '行へのコメント',
};

/**
 * 工程ではないが、進行状況に並べる段階を含む。baseline は、実装の前に元の版で行う検証。
 * receive は、差分ができた後に人が受け取る段階。
 */
export const STAGES: Names<Stage | 'baseline' | 'receive'> = {
  choose: '作業環境の選択',
  baseline: '変更前の検証',
  respond: '相談',
  plan: '要件・設計',
  replan: '分担の見直し',
  implement: '実装',
  verify: '検証',
  review: 'レビュー',
  observe: '観測',
  decide: '総合判断',
  receive: '受け取り',
};

export const WORKING: Names<Stage> = {
  choose: '作業環境を選んでいます',
  respond: '依頼を確認しています',
  plan: '確認する内容を整理しています',
  replan: '残作業の順序と分担を見直しています',
  implement: '実装を進めています',
  verify: '検証を進めています',
  review: '変更を確認しています',
  observe: 'コードと条件を確認しています',
  decide: '検証と観測結果を照合しています',
};

export const LENSES: Names<Lens> = {
  acceptance: '受け入れ条件',
  scope: '変更範囲',
  maintenance: '保守性',
};

export const OBSERVERS: Names<Lens> = {
  acceptance: '受け入れ条件',
  scope: '委任範囲',
  maintenance: '既存の動作',
};

export const VERDICTS: Names<Verdict> = {
  pass: '合格',
  change: '要修正',
  unsure: '保留・要判断',
  needs_check: '保留・検証の追加待ち',
  pending: '未判定',
};

/** 総合判断の担当がいないときの、観点ごとの助言。採否を決めないので、合格とは書かない。 */
export const ADVICE: Names<Verdict> = {
  pass: '指摘なし',
  change: '修正の提案',
  unsure: '保留・要判断',
  needs_check: '保留・検証の追加待ち',
  pending: '未判定',
};

export const VERDICT_TONES: Readonly<Record<Verdict, Tone>> = {
  pass: 'good',
  change: 'attention',
  unsure: 'hold',
  needs_check: 'hold',
  pending: 'idle',
};

/** keep は以前の問題への回答にだけ使われる。 */
export const USES: Names<Exclude<JudgmentResponse['use'], 'keep'>> = {
  fix: '修正',
  dismiss: '見送り',
  ask: '保留・人に確認',
};
export const EARLIER_USES: Names<JudgmentResponse['use']> = {
  fix: '修正が必要',
  keep: '解消と判断',
  dismiss: '撤回',
  ask: '保留・人に確認',
};

export const BASES: Names<Correction['basis']> = {
  explicit: '明示された条件',
  necessary: '目的に必要な条件',
  regression: '変更前の動作',
};

export const REPAIR_FROM: Names<NonNullable<Judgment['repair_from']>> = {
  current: '現案',
  previous: '直前の候補',
  original: '原版',
};

export const OUTPUT_KINDS: Names<OutputKind> = {
  research: '調査',
  epic: 'エピックの起案',
  'research-epic': '調査とエピックの起案',
  page: '利用者向けページの下書き',
  inspect: '依存関係・設定の点検',
  plan: '開発の提案',
  trial: '試作',
};

export const BACKENDS: Names<CatalogBackend['kind']> = {
  docker: 'Docker',
  kubernetes: 'Kubernetes',
  manager: 'Agent Manager',
  http: 'HTTP API',
};

export const BEHAVIOR_STATES: Labels<NonNullable<BehaviorRun['status']>> = {
  same: { label: '一致', tone: 'active' },
  different: { label: '変化あり', tone: 'active' },
  unknown: { label: '確認できず', tone: 'attention' },
  unstable_base: { label: '原版が不安定', tone: 'attention' },
  skipped: { label: '対象外', tone: 'idle' },
  no_input: { label: '未実施', tone: 'idle' },
};

export const TRENDS: Names<NonNullable<BehaviorRun['trend']>> = {
  changed: '前の候補とも異なります',
  unchanged: '前の候補と同じです',
  returned: '以前の結果に戻りました',
};

export const SAMPLES: Names<Exclude<Sample['status'], 'ok'>> = {
  unavailable: '実行できず',
  timeout: '時間切れ',
  invalid: '形式が不正',
  unstable: '再実行で結果が変化',
};

export const TRIALS: Names<Trial['status']> = {
  verified: '検証・レビュー済み',
  check_failed: '検証不成立・レビュー前',
  changes_requested: '検証後に要修正',
};

export const NOTE_MODES: Names<FeedbackMode> = {
  watch: '再発を追跡',
  withdraw: '参考利用を停止',
  reject: 'この版を不採用',
  clear: '追記を解除',
};

/** 作業環境を決めた人や仕組み。受付時の記録から示す。 */
export const SELECTIONS: Names<NonNullable<Preparation['method']>> = {
  requested: '依頼した人が指定',
  single: '条件に合うものが 1 つ',
  rule: '登録した情報と優先順から決定',
  agent: 'AI が候補から選択',
};

/** 受付の後に許可や登録が変わった保留。戻れば、受付時に固定した内容から続けられる。 */
export const REFUSALS: Names = {
  revoked: '受付時の許可が、今の設定にありません',
  unregistered: 'このプロジェクトの登録を使えません',
  moved: 'このプロジェクトの登録先が変わっています',
  forbidden: '今の設定では許可されていない内容です',
};

/** 担当の AI を使えない保留。auth と limit は、別の担当に引き継がずに止めたもの。 */
export const AGENT_STOPS: Names = {
  providers_unavailable: '使える AI がないため止めました',
  provider_auth: 'AI の認証を直す必要があります',
  auth: 'AI の認証を直す必要があります',
  provider_quota: 'AI の利用上限で止まりました',
  limit: 'AI の利用上限で止まりました',
  provider_model: '指定した AI のモデルを使えません',
  provider_missing: 'AI の CLI が実行環境にありません',
  unexpected_model: '指定と違うモデルが使われたため止めました',
};

export const EVENTS: Names = {
  created: '依頼を登録',
  proposal: '提案が完成',
  approve: '提案を承認',
  revise: '修正を依頼',
  replan: '進め方の変更を依頼',
  dependency: '作業の依存関係を確認',
  scheduled: '分担を見直し',
  checkpoint: '途中成果を保存',
  planning_question: '回答を待っています',
  amend: '条件を変更',
  candidate: '変更を保存',
  part: '担当分を保存',
  observed: '観測を受領',
  overlap: '検証中に観測を開始',
  observation_unavailable: '一部の観測を保留',
  amend_unchanged: '条件の変更に返答（差分は変更なし）',
  revise_unchanged: '指摘に返答（差分は変更なし）',
  retry_observer: '観測を再取得',
  operation: '比較する操作を検討',
  operation_unavailable: '操作の提案を取得できず',
  measured_base: '原版で操作を実行',
  measured: '候補で操作を実行',
  verified: '検証に合格',
  review: 'レビュー結果',
  ready: '差分の確認待ち',
  feedback: '記録に追記',
  knowledge_pr: '知識の改善を提案',
  rework: '自動修正',
  needs_check: '検証の追加待ち',
  recheck: '検証を追加',
  apply_amendment: '訂正を反映',
  rework_limit: '自動修正を停止',
  unsure: '判断を保留',
  answer: '回答を受領',
  accept: '差分を承認',
  publishing: '公開先を確認',
  // 最初の作成でも、修正した版での更新でも残る。
  published: 'PR に反映',
  publish_failed: '公開を保留',
  publish_unconfirmed: '公開の結果が未確認',
  pr_checked: 'PR の状態を照合',
  // 次の 4 つは自動の確認で残る。操作した人はいない。
  pr_watched: 'PR の状態を自動で確認',
  pr_watch_failed: 'PR の自動確認に失敗',
  pr_watch_recovered: 'PR の自動確認が回復',
  pr_feed: 'PR の投稿と CI を取得',
  pr_review: 'PR のレビューを開始',
  pull_review: 'PR のレビュー結果',
  pr_attention: 'PR の確認を人に引き継ぎ',
  merged: 'PR のマージを確認',
  page_pending: 'ページの反映を開始',
  page_unconfirmed: 'ページの反映結果が未確認',
  page_not_applied: 'ページは未反映',
  page_verified: 'ページの反映を照合',
  page_released: 'ページの保留を解除',
  cancel: '取り消し',
  pause: '一時停止',
  resume: '処理を再開',
  retry: '再試行',
  retry_output: '出力を再取得',
  unmet: '未実施の作業を報告',
  selected: '作業環境を選択',
  selection_missing: '作業環境を決められず',
  base_image: '基本の作業環境を固定',
  environment_ready: '作業環境を固定',
  baseline_start: '変更前の検証を開始',
  baseline_reused: '変更前の検証を再利用',
  environment: '作業環境を確認',
  revoked: '許可の取り消しで保留',
  unregistered: 'プロジェクトの登録を使えず保留',
  moved: 'プロジェクトの登録先が変わり保留',
  forbidden: '許可されていないため保留',
  reconnecting: '再接続',
  cleanup_blocked: '片付けを保留',
  cleanup: '片付けを再開',
  snapshot: '保存済みの入力を確認',
  backend: '実行先を確認',
  check_io: '検証結果が未確定',
  check_start: '検証コマンドを確認',
  invalid_output: '応答の形式を確認',
  request: '工程の入力を確認',
  auth: '認証を確認',
  limit: '利用上限に到達',
  handover: '担当を切り替え',
  providers_unavailable: '使える AI がなく保留',
  provider_auth: '認証を使えず',
  provider_quota: '利用上限に到達',
  provider_model: '指定のモデルを使えず',
  provider_missing: 'CLI が見つからず',
  unexpected_model: '指定と違うモデルを使用',
  cli: 'CLI が失敗',
  process: 'CLI を実行できず',
  output_limit: '出力の上限で停止',
  too_large: '結果が大きく保存できず',
  deadline: '期限切れ',
  scope: '変更範囲を確認',
  unchanged: '変更なし',
  lost: '実行環境を確認',
  timeout: '時間切れ',
  turn_limit: 'ターン上限で停止',
  redirect: '依頼を訂正',
  delivered: '成果を保存',
  sharing: '成果の引き継ぎを変更',
  inspect: '登録した検査で点検',
  inspected: '点検の結果',
  inspection_context: '点検の結果を渡す範囲を決定',
  inspection_unavailable: '点検を実行できず',
  baseline: '変更前の検証に合格',
  'baseline-failure': '変更前の検証に失敗あり',
  rotate: '作業環境を作り直し',
  reference: '参照する成果を確認',
  usage: '使用量を記録できず',
  usage_totals: '使用量の内訳なしで続行',
};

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
