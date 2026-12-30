import type { Bundle } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { DecisionChanges } from '@sacty/contracts/task';

import { skillProject } from './files.js';

/**
 * Compares the decisions of a project that were fixed at intake with others.
 * Only the text and its stages count. A new commit alone is not a change.
 */
export function compareDecisions(
  before: Bundle,
  after: Bundle,
  project: string,
): Required<Omit<DecisionChanges, 'versions'>> {
  const old = index(before, project);
  const current = index(after, project);
  const kept = [...old.keys()].filter((source) => current.has(source));
  return {
    added: [...current.keys()].filter((source) => !old.has(source)).sort(),
    changed: kept.filter((source) => digest(old.get(source)) !== digest(current.get(source))).sort(),
    removed: [...old.keys()].filter((source) => !current.has(source)).sort(),
  };
}

/** The text of each decision by its source and stage. */
function index(bundle: Bundle, project: string): Map<string, Record<string, string>> {
  const found = new Map<string, Record<string, string>>();
  for (const [stage, material] of Object.entries(bundle)) {
    for (const item of Object.values(material?.knowledge ?? {})) {
      if (skillProject(item) !== project) continue;
      found.set(item.source, { ...found.get(item.source), [stage]: item.text });
    }
  }
  return found;
}
