import type { Report } from '@/lib/types';

// 部品やアイコンと名前が重ならないよう、詳細表示で読む共通の型に別名を付ける。
export type {
  Answer as AnswerView,
  Artifact as ArtifactView,
  Basis as CitationView,
  BehaviorRun as BehaviorView,
  Brief as BriefView,
  Check as CheckView,
  ContextMaterial as PinnedContextView,
  Creator as CreatorView,
  DecisionChanges as ContextChangesView,
  DecisionRecord as DecisionRecordView,
  Detail as DetailView,
  ExampleComparison as ComparisonView,
  Exchange as ExchangeView,
  HistoryEvent as EventView,
  Journal as RecordView,
  Judgment as JudgmentView,
  JudgmentResponse as ResponseView,
  Output as OutputView,
  PageDocument as PageView,
  Preparation as PreparationView,
  Recollection as RecordEntryView,
  Sample as SampleView,
  StageMaterial as MaterialView,
  Task as TaskView,
  Withdrawal as WithdrawalView,
} from '@/lib/types';

export type List<T> = readonly T[] | null | undefined;
export type ReportsView = Readonly<Record<string, Report>>;
