// Git で登録したプロジェクトの設定。正本は Git で、変更はドラフト PR になる。
// 確認の結果にある preview を付けて同じ内容を送ると、提案になる。

import type { definitionFiles } from '@sacty/contracts/project';

export type {
  DefinitionCommit,
  DefinitionFile,
  DefinitionTexts,
  ImpactKind,
  ProjectChange,
  ProjectEdit,
  ProjectEditResult,
  ProjectSettings,
  ProposalState,
  SettingsImpact,
  SettingsProposal,
} from '@sacty/contracts/project-edit';

/** 設定の 2 ファイルの名前。契約の値と違えば、型検査で分かる。 */
export type DefinitionNames = typeof definitionFiles;
