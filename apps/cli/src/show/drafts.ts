/** Where a verified change becomes a draft pull request before anybody has approved it. */
import { permitsDrafts } from '@sacty/application/permission';
import type { Config } from '@sacty/contracts/config';

import { row } from '../extra/output.js';

/**
 * The repositories on GitHub by the project of the settings that names them, with
 * the same rule as for a new request. Registered projects name theirs in Git.
 */
export function draftTargets(config: Config): Map<string, string> {
  const drafting = Object.entries(config.projects).filter(([, project]) => permitsDrafts({ config }, project));
  return new Map(drafting.map(([name, { github = '' }]): [string, string] => [name, github]));
}

/** Named before a request, because nobody is asked again before the draft is written. */
export function draftLines(label: string, targets: Iterable<[name: string, github: string]>): string[] {
  const places = [...targets].map(([name, github]) => row(`  ${name}`, github));
  if (places.length === 0) return [];
  return [row(label, '検証後、差分の承認を待たずにドラフト PR を自動で作成'), ...places];
}
