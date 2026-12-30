/** What the instructions of several stages have in common. */
import type { Project } from '@sacty/contracts/config';
import type { Instructions, Reference } from '@sacty/contracts/job';
import type { Task } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';
import { criteria, originalCriteria } from '@sacty/domain/task';
import { testChanges } from '@sacty/domain/verification';

import { ApplicationError } from '../errors.js';
import { checkSources, requireInspections, visibleReferences } from '../outputs.js';
import type { Dependencies } from '../service.js';
import type { Turn } from './turn.js';

/** What people have stated in their own words, with every later answer. */
export function statement({ input, answers, guidance }: Task): Omit<Instructions, 'criteria'> {
  const { title, request, allowed_paths } = input;
  return { title, request, answers, human_direction: guidance, allowed_paths };
}

/** The statement with the agreement that applies now, for every role that makes or judges a change. */
export function agreement(task: Task): Instructions {
  const { amendments = [], brief } = task;
  const agreed: Instructions = { ...statement(task), criteria: criteria(task), approved_brief: brief };
  if (amendments.length === 0) return agreed;
  return { ...agreed, original_criteria: originalCriteria(task), amendments };
}

/** How the tests of the current version differ, if that needs an explanation. */
export function changedTests(task: Task): string | undefined {
  const { detail, signals } = testChanges(task, task.checks ?? []);
  return signals.length > 0 ? detail : undefined;
}

/**
 * The earlier results that the task builds on, if all of them may still be
 * used. A change also has to be verifiable with the inspections that it
 * answers, both under the fixed settings and under those in force.
 */
export async function confirmedReferences(
  deps: Pick<Dependencies, 'tasks' | 'settings'>,
  turn: Turn,
  signal?: AbortSignal,
): Promise<Reference[]> {
  const { task, pinned } = turn;
  const sources = await checkSources(deps, task, signal);
  if (task.inspecting !== true && task.stage !== 'plan' && task.stage !== 'choose') {
    for (const project of [pinned.project, currentProject(turn)]) requireInspections(sources, project);
  }
  return visibleReferences(sources, undefined);
}

/** The project under the settings in force. They can have withdrawn what was fixed at intake. */
export function currentProject({ task, settings }: Pick<Turn, 'task' | 'settings'>): Project {
  const project = lookup(settings.config.projects, task.input.project);
  if (project === undefined) throw new ApplicationError('sharing');
  return project;
}
