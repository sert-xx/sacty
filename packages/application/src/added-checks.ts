import type { Task } from '@sacty/contracts/task';

type Origin = Pick<Task, 'definition' | 'input'>;

/** Why a task waits for another check, and where the operator adds one for it. */
export function missingCheck(task: Origin): string {
  return `必須の検証記録が足りません。管理者が確認済みの検証を${place(task)}に追加し、同じ差分を再検証してください。再検証も、この依頼に固定した作業環境で行います。`;
}

/** What to look at if the settings in force add nothing to a task of a registered project. */
export function nothingAdded(task: Origin): string {
  return `この依頼に追加された検証がありません。${place(task)}に、今の検証とは別の検証があることと、url と repository が受付時の Git と同じことを確認し、再起動してから再検証してください`;
}

/** A registered project keeps its accepted definition, so a change in Git would not reach the task. */
function place({ definition, input }: Origin): string {
  if (definition === undefined) return '設定の checks 末尾';
  return `運用設定の git_access.added_checks（登録名 ${input.project}、対象 ${input.target ?? ''}）`;
}
