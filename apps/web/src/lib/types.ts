// サーバーと画面で共用する JSON の型。形は @sacty/contracts が決め、画面では型だけを参照する。
//
//   GET  /api/me                               Creator（サーバーが確認した今の利用者）
//   GET  /api/tasks/{id}/audit?delivery=N      AuditView | null
//   POST /api/tasks/{id}/audit                 AuditAction → AuditView
//   GET  /api/catalog                          Catalog
//   GET  /api/tasks                            (TaskRow | DamagedTask)[]（splitTasks で分ける）
//   GET  /api/older-tasks?updated=&id=         OlderTasks（人が求めたときだけ。olderPath で作る）
//   POST /api/tasks                            NewTaskInput → Task（key を使う）
//   GET  /api/tasks/{id}                       Detail
//   POST /api/tasks/{id}/develop               DevelopmentRequest → DevelopmentResult
//   POST /api/tasks/{id}/actions               ActionInput → Task
//   GET  /api/tasks/{id}/diff?digest=          text（確認用の差分）
//   GET  /api/tasks/{id}/patch?digest=         text（検証済みの納品用パッチ）
//   GET  /api/tasks/{id}/context               ContextMaterial（受付時に固定した規約）
//   GET  /api/tasks/{id}/context/changes       DecisionChanges
//   POST /api/tasks/{id}/recall                RecallQuery → Journal
//   POST /api/tasks/{id}/feedback              FeedbackInput → Task
//   POST /api/tasks/{id}/learn                 LearnInput → Task（key を使う）
//   POST /api/tasks/{id}/pages/preview         PagePreviewInput → PagePreview
//   POST /api/tasks/{id}/pages/publish         PagePublishInput → Task
//   POST /api/tasks/{id}/pages/reconcile       PageReconcileInput → Task
//   POST /api/tasks/{id}/pages/release         PageReleaseInput → Task（再送はしない）
//   GET  /api/artifacts/{ref}                  Artifact
//   POST /api/artifacts/{ref}/sharing          SharingInput → Task
//   GET  /api/contexts/{name}?project=         ContextMaterial（現在の規約）
//   GET  /api/projects/{name}/survey?target=&backend=  Survey（backend は依頼で送る実行先。省けば既定）
//   GET  /api/projects/{name}/preview          ProjectPreview（Git で登録した案件だけ。呼ぶたびに Git を読む）
//   GET  /api/admin/contexts/{name}            ContextFiles（admin が必要）
//   POST /api/admin/context-edit               ContextEditInput → ContextChange（admin が必要）
//   POST /api/admin/tasks/{id}/knowledge       KnowledgeInput → KnowledgePreview（admin が必要）
//   GET  /api/admin/projects/{name}/settings   ProjectSettings（admin が必要。呼ぶたびに Git を読む）
//   POST /api/admin/projects/{name}/settings   ProjectEdit → ProjectEditResult（admin が必要）
//
// key で重複を防げるのは新規依頼と知識案の依頼だけ。同じ内容の再送には同じ key を使う。
// 同じ key で内容を変えると 409 になる。Issue からの依頼は key によらず Issue ごとに 1 件。
// ほかの操作は表示中の revision を送り、食い違えば 409 になる。自動で再送しない。
// サーバーは未知の項目を拒否するので、送信用の型にない項目は加えない。
//
// 型は応答の値を確かめない。新しい版のサーバーは、ここにない状態や種類も返せる。
// 値から表示名を引くときは lookup を使い、見つからない場合の表示を決める。

export type * from './types/artifact';
export type * from './types/catalog';
export type * from './types/context';
export type * from './types/record';
export type * from './types/settings';
export type * from './types/task';
