// 依頼の詳細、操作、観測、判断。

import type {
  Attempt as StoredAttempt,
  AttemptRecord as StoredAttemptRecord,
  BehaviorRun as StoredBehaviorRun,
  Detail as StoredDetail,
  Task as StoredTask,
  Verification as StoredVerification,
} from '@sacty/contracts/task';

export type { Answer, Check, Problem, Sample, ToolNeed, Unmet, Usage } from '@sacty/contracts/job';
export type {
  Amendment,
  Assessment,
  Brief,
  Correction,
  Decision,
  DecisionRecord,
  Finding,
  Judgment,
  Order as WorkOrder,
  Report,
  Response as JudgmentResponse,
  Schedule,
  Signal,
  Verdict,
} from '@sacty/contracts/policy';
export type {
  Action as ActionInput,
  ActionKind,
  ChangedCondition,
  DevelopmentConditions,
  DevelopmentPreview,
  DevelopmentRequest,
  DevelopmentResult,
  Candidate,
  Comparison as ExampleComparison,
  CostGap,
  CostSummary,
  EnvironmentImage,
  Exchange,
  HistoryEvent,
  Input as TaskInput,
  Match as RecordMatch,
  NewInput as NewTaskInput,
  OtherPost,
  Part,
  PostReason,
  Preparation,
  PricedUsage,
  PullComment,
  PullFeed,
  PullPosts,
  PullReview,
  QuoteChange,
  ReceivedPost,
  RecordedStatus,
  ScheduleRecord,
  SourceChange,
  SourceOutline,
  TestEdit,
  Traffic,
  UsageRecord,
  UsedAgent,
  Withdrawal,
} from '@sacty/contracts/task';

// 応答は、照合用の値や実行環境の指定など、画面で使わない項目も含む。
// 次の型は画面で使う項目だけを選ぶ。項目の型は契約と同じなので、契約から項目が消えるか
// 名前が変わるとコンパイルに失敗する。足りない値を画面で補わず、必要な項目を加える。

/** 実行中の処理。担当と経過時間の表示にだけ使う。 */
export type Attempt = Pick<StoredAttempt, 'lens' | 'verify_id' | 'part' | 'started' | 'deadline'>;

/** 終わった AI の試行。code は、結果を採用しなかった理由で、採用した試行では省略される。 */
export type AttemptRecord = Pick<
  StoredAttemptRecord,
  'id' | 'revision' | 'stage' | 'lens' | 'part' | 'agent' | 'started' | 'code' | 'usage'
>;

/** 検証の番号は 1 始まり。failed は最初に失敗した番号で、すべて成功なら省略される。 */
export type Verification = Pick<
  StoredVerification,
  | 'id'
  | 'revision'
  | 'candidate_id'
  | 'digest'
  | 'count'
  | 'failed'
  | 'conditions_revision'
  | 'diagnostic'
  | 'additional_failures'
  | 'matches'
  | 'image'
  | 'pin_digest'
>;

export type BehaviorRun = Pick<
  StoredBehaviorRun,
  | 'id'
  | 'previous_id'
  | 'candidate_id'
  | 'digest'
  | 'scope'
  | 'probe_id'
  | 'summary'
  | 'input'
  | 'before'
  | 'after'
  | 'status'
  | 'trend'
>;

type TaskFields = Pick<
  StoredTask,
  | 'id'
  | 'revision'
  | 'state'
  | 'stage'
  | 'input'
  | 'created_by'
  | 'issue_author'
  | 'created'
  | 'updated'
  // 受付時に固定した内容
  | 'base'
  | 'branch'
  | 'github'
  | 'pr_first'
  | 'issue_url'
  | 'published_url'
  | 'pr_head'
  | 'member'
  | 'bundle'
  | 'service_work'
  | 'operation'
  | 'delivery'
  | 'origin'
  | 'jira_report'
  | 'external_review'
  | 'repair_pull'
  | 'pr_status'
  | 'pr_previous'
  | 'pr_watch_failed'
  | 'pr_feed'
  | 'pr_review'
  | 'demo'
  | 'notes_only'
  | 'inspecting'
  | 'remote_source'
  | 'excluded'
  | 'source_paths'
  | 'agent_names'
  | 'settings_revision'
  | 'context_digest'
  | 'context_versions'
  | 'environment'
  | 'definition'
  | 'base_image'
  // 進み方
  | 'after'
  | 'problem'
  | 'unmet'
  | 'action_at'
  | 'preference'
  | 'route_reason'
  | 'brief'
  | 'proposal_evidence'
  | 'amendments'
  | 'answers'
  | 'guidance'
  | 'revision_paths'
  | 'sent_back'
  | 'repair'
  | 'parts'
  | 'merge'
  | 'work_order'
  | 'schedules'
  | 'auto_planned'
  // 候補と検証
  | 'candidate'
  | 'checks'
  | 'check_notes'
  | 'checked'
  | 'skip_counts'
  | 'feedback'
  | 'reviews'
  | 'reports'
  | 'decisions'
  | 'carry_corrections'
  | 'pr_repairs'
  // 使用量
  | 'reworks'
  | 'max_reworks'
  | 'retries'
  | 'runs'
  | 'usage'
  | 'traffic'
  // 成果
  | 'outputs'
  | 'study'
  | 'knowledge_prs'
  | 'page_targets'
  | 'development'
  | 'page_pending'
  | 'page_results'
>;

/**
 * 時刻はすべてミリ秒。created_by は、作成者を記録していない依頼でだけ省略される。
 * issue_author は Issue を書いた人で、分からないときは省略される。依頼の作成者とは限らない。
 */
export interface Task extends TaskFields {
  active?: Attempt;
  peers?: Attempt[];
  /** 終わった順。試行ごとの記録を始める前に受け付けた依頼では省略される。 */
  attempts?: AttemptRecord[];
  verifications?: Verification[];
  measuring?: BehaviorRun;
  behavior?: BehaviorRun[];
}

/** actions は今できる操作。ここにない操作は表示しない。 */
export type Detail = Omit<StoredDetail, 'task'> & { task: Task };
