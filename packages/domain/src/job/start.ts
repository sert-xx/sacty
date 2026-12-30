/**
 * Whether a CLI can do a stage at all under the prohibitions of a project. The
 * controller asks before it accepts a request, and the runtime before it starts
 * the CLI. Only the runtime knows the files and the difference, so it can still
 * refuse more than this.
 */
import type { Denial, Material } from '@sacty/contracts/config';
import type { Request } from '@sacty/contracts/job';

import { short } from '../policy.js';
import { commandProblem, readProhibitions, type Restricted } from './prohibitions.js';

/** A worker with what is certain about its stage before any file is known. */
export type Worker = Restricted & Pick<Request, 'stage'> & { context: Pick<Material, 'knowledge' | 'skills'> };

/**
 * Why the stage cannot start. Every reason is there once and names its file, but
 * never quotes the rule. None of them is a fault of the login or the provider.
 */
export function startProblems(worker: Worker): string[] {
  const { agent, context } = worker;
  const own = (context.denials ?? []).filter(({ provider }) => provider === agent.provider);
  return [...new Set(own.flatMap((denial) => problemOf(denial, worker) ?? []))];
}

/**
 * Whether the worker has to open files itself. Otherwise the prompt can hold a
 * small input as a whole, which depends on the files.
 */
export function needsFiles({ agent: { provider }, context, stage }: Worker): boolean {
  if (stage === 'plan' || stage === 'implement') return true;
  if (provider === 'codex' && stage !== 'observe' && stage !== 'decide') return true;
  return hasDocuments(context);
}

/**
 * Whether the stage starts with commands that only the CLI refuses. It misses
 * other notations and what a script does, so people have to know.
 */
export function reliesOnRefusal(worker: Worker): boolean {
  return hasShell(worker) && readProhibitions(worker).commands.length > 0;
}

function problemOf(denial: Denial, worker: Worker): string | undefined {
  const { refusal, tools } = readProhibitions({ agent: worker.agent, context: { denials: [denial] } });
  if (refusal !== undefined) return refusal;
  // The choice of an environment gets no tool that could be forbidden.
  if (worker.stage === 'choose') return undefined;
  const conflict = 'command' in denial ? commandConflict(denial.command, worker) : toolConflict(tools, worker);
  if (conflict === undefined) return undefined;
  const reason = `${denial.source}: ${conflict}`;
  return short(reason, 300) ? reason : conflict;
}

function commandConflict(command: readonly string[], worker: Worker): string | undefined {
  return hasShell(worker) ? commandProblem(command) : undefined;
}

/**
 * Codex opens files with its shell. A consultation has the lookup instead, and
 * the choice of an environment has no files.
 */
function hasShell(worker: Worker): boolean {
  const { agent, stage } = worker;
  return agent.provider === 'codex' && stage !== 'respond' && stage !== 'choose' && needsFiles(worker);
}

function toolConflict(tools: ReadonlySet<string>, { context, stage }: Worker): string | undefined {
  if (tools.has('Read')) return 'すべてのファイルの読み取りが禁止されています。';
  if (stage === 'respond' && tools.has('Grep') && hasDocuments(context)) {
    return '資料を読むための道具が検索を兼ねるため、検索の禁止と両立しません。';
  }
  // The other stages can do without a search if the prompt names every file.
  const needed = stage === 'implement' ? ['Glob', 'Grep', 'Edit'] : [];
  const missing = needed.filter((tool) => tools.has(tool));
  if (missing.length === 0) return undefined;
  return `この工程に必要な道具（${missing.join('、')}）が禁止されています。`;
}

function hasDocuments({ knowledge = {}, skills }: Worker['context']): boolean {
  return Object.keys(skills).length + Object.keys(knowledge).length > 0;
}
