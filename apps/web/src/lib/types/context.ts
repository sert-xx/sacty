// 規約と知識。編集と提案は、preview を省くと確認だけを行い、返された preview を付けて送ると保存する。

export type {
  ContextVersion,
  Material as StageMaterial,
  Skill as ContextItem,
  UnavailableFeature,
} from '@sacty/contracts/config';
export type {
  ContextChange,
  ContextEdit as ContextEditInput,
  ContextFiles,
  ContextMaterial,
  ContextRecord,
  DecisionChanges,
  ItemUse,
  KnowledgePR,
  KnowledgePreview,
  KnowledgeRequest as KnowledgeInput,
  PublicLayer as ContextLayer,
} from '@sacty/contracts/task';
