import type {
  Artifact,
  Basis,
  Detail,
  QuoteChange,
  SourceChange,
  SourceOutline,
  Task,
} from '@sacty/contracts/task';
import { headline } from '@sacty/domain/policy';
import { shorten } from '@sacty/domain/task';

import { isApplicationError } from '../errors.js';
import {
  artifactKind,
  bindEvidence,
  checkSources,
  isInternal,
  loadArtifact,
  trialLabel,
  type Source,
} from '../outputs.js';
import type { Dependencies } from '../service.js';
import { ifIntact } from '../versions.js';

type SourceDependencies = Pick<Dependencies, 'tasks' | 'settings'>;
/** A citation and the artifact that contains it. */
type Cited = Omit<QuoteChange, 'position' | 'new_line'>;

/**
 * Shows which sources of a task have a later edition. It is for the reader
 * only: neither the task nor an earlier decision changes. If the sources may no
 * longer be used, the warning says so and nothing of them is shown.
 */
export async function compareSources(
  deps: SourceDependencies,
  task: Task,
  artifact: Artifact | undefined,
  signal?: AbortSignal,
): Promise<Pick<Detail, 'source_changes' | 'source_warning'>> {
  if ((task.input.from ?? []).length === 0 && !task.development) return {};
  let entries: Source[];
  try {
    ({ entries } = await checkSources(deps, task, signal));
  } catch (error) {
    if (!isApplicationError(error)) throw error;
    return { source_warning: error.message };
  }

  const cited: Cited[] = artifact === undefined ? [...(task.proposal_evidence ?? [])] : basisOf(artifact);
  for (const source of entries) {
    if (source.internal) continue;
    cited.push(...basisOf(source.artifact).map((basis) => ({ ...basis, used_by: source.reference.ref })));
  }
  const changes: SourceChange[] = [];
  for (const source of entries) {
    const { ref } = source.reference;
    if (source.latest.ref === ref) continue;
    const quotes = cited.filter((citation) => citation.ref === ref);
    changes.push(await compareEditions(deps, task.input.project, source, quotes, signal));
  }
  return changes.length === 0 ? {} : { source_changes: changes };
}

async function compareEditions(
  deps: SourceDependencies,
  project: string,
  { reference, artifact, latest, internal }: Source,
  cited: readonly Cited[],
  signal: AbortSignal | undefined,
): Promise<SourceChange> {
  const change: SourceChange = { ref: reference.ref, latest: latest.ref, status: 'compared' };
  if (reference.ancestor === true) change.ancestor = true;
  if (latest.withdrawn === true) return { ...change, status: 'withdrawn' };
  if (internal) return { ...change, status: 'internal' };
  const next = await ifIntact(() => loadArtifact(deps, project, latest.ref, signal));
  if (next?.source_text === undefined) return { ...change, status: 'unavailable' };
  if (isInternal(next)) return { ...change, status: 'internal' };

  change.before = outlineOf(artifact);
  change.after = outlineOf(next);
  const [before, after] = [conditionsOf(artifact), conditionsOf(next)];
  if (before.length !== after.length || before.some((condition, i) => condition !== after[i])) {
    change.before.conditions = before;
    change.after.conditions = after;
  }
  const lines = next.source_text.split('\n');
  if (cited.length > 0) change.quotes = cited.map((citation) => locate(citation, lines));
  return change;
}

function locate(citation: Cited, lines: readonly string[]): QuoteChange {
  const found = lines.flatMap((line, i) => (line.includes(citation.quote) ? [i + 1] : []));
  if (found.length === 0) return { ...citation, position: 'missing' };
  if (found.length > 1) return { ...citation, position: 'ambiguous' };
  const [line] = found;
  return { ...citation, position: line === citation.line ? 'same' : 'moved', new_line: line };
}

function outlineOf(artifact: Artifact): SourceOutline {
  const { base, corrections = [] } = artifact;
  const outline: SourceOutline = {
    kind: artifactKind(artifact),
    base,
    summary: shorten(summaryOf(artifact), 180),
  };
  const correction = corrections.at(-1);
  if (correction !== undefined) outline.correction = shorten(correction.answer, 180);
  return outline;
}

function summaryOf({ trial, title, content }: Artifact): string {
  const { page, epic } = content;
  if (trial !== undefined) {
    return `${trialLabel(trial.status)}\u3000${title}\u3000最終報告\u3000${trial.summary}`;
  }
  if (page !== undefined) return `${page.title}\u3000${page.intro}`;
  return epic === undefined ? headline(content) : `${epic.title}\u3000${epic.outcome}`;
}

/** The criteria that the result itself states, which its citations refer to by number. */
function conditionsOf({ trial, content }: Artifact): string[] {
  return trial?.criteria ?? content.proposal?.criteria ?? content.epic?.acceptance ?? [];
}

function basisOf(artifact: Artifact): Basis[] {
  const { trial, content, cited } = artifact;
  return trial === undefined
    ? bindEvidence(content.evidence, conditionsOf(artifact), cited)
    : (trial.basis ?? []);
}
