import type { Config } from '@sacty/contracts/config';
import { definitionFiles } from '@sacty/contracts/project';
import type { TargetDefinition } from '@sacty/contracts/project';

import { lookup } from '../policy/shape.js';

/**
 * Repeats no check, because people read this who may not see the settings of the
 * operator, and an argument there can hold a secret.
 */
const advice = `プロジェクトの編集者が、対象で使う作業環境の selectable_checks（選べる検証）を運用者に確かめ、合うものを ${definitionFiles.repositories} のその対象の checks に書いてください。合うものがなければ、運用者が運用設定の environments で、その環境の selectable_checks に検証を追加し、再起動してください`;

/**
 * What to do about a target for which nothing would run. Undefined if the target
 * selects a check, if one of its environments always runs one, or if there is
 * none to select.
 */
export function adviseSelection(
  { checks = [], environments: wanted }: Pick<TargetDefinition, 'checks' | 'environments'>,
  registered: Config['environments'] = {},
): string | undefined {
  if (checks.length > 0) return undefined;
  const environments = (wanted ?? Object.keys(registered)).map((name) => lookup(registered, name));
  if (environments.some((environment) => (environment?.checks ?? []).length > 0)) return undefined;
  const offered = environments.some((environment) => (environment?.selectable_checks ?? []).length > 0);
  return offered ? advice : undefined;
}
