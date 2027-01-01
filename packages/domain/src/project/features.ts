import {
  maxChecks,
  type Config,
  type GitFeatures,
  type Inspection,
  type PageTarget,
  type Project,
} from '@sacty/contracts/config';
import { sameRepository } from '@sacty/contracts/git-url';
import type { TargetDefinition } from '@sacty/contracts/project';
import type { ProjectFeatures, Task } from '@sacty/contracts/task';

import { lookup } from '../policy/shape.js';
import { same } from './compare.js';

/** Names alone are not capabilities. A replacement registration must receive a new grant. */
export function gitFeatures(config: Config, name: string, url: string): GitFeatures | undefined {
  const granted = lookup(config.git_access?.features ?? {}, name);
  if (
    !granted ||
    !sameRepository(granted.url, url) ||
    !sameRepository(lookup(config.registrations ?? {}, name) ?? '', url)
  )
    return undefined;
  if (Object.hasOwn(config.projects, name) || Object.hasOwn(config.registration_faults ?? {}, name))
    return undefined;
  return granted;
}

type Options = Pick<Project, 'checks' | 'inspections' | 'comparison'>;
export type SelectionResult =
  | { options: Options; issue?: never }
  | { options?: never; issue: 'missing' | 'repository' | 'checks' | 'orchestrator' };

/**
 * An inspection names the operator's entire command, never a mutable position.
 * Select it once and keep its position when the environment appends its checks.
 * The effective list still has to match the selected environment's allow-list.
 */
export function targetOptions(
  config: Config,
  name: string,
  url: string,
  target: TargetDefinition,
): SelectionResult {
  const checks = [...(target.checks ?? [])];
  if (!target.features) return { options: { checks } };
  const grant = gitFeatures(config, name, url);
  const profile = lookup(grant?.profiles ?? {}, target.features);
  if (!profile) return { issue: 'missing' };
  if (!sameRepository(profile.repository, target.repository)) return { issue: 'repository' };
  if (!config.defaults.orchestrator) return { issue: 'orchestrator' };
  const inspections: Inspection[] = [];
  for (const { command, ...detail } of profile.inspections ?? []) {
    const index = checks.findIndex((candidate) => same(candidate, command));
    const check = index >= 0 ? index + 1 : checks.push(command);
    inspections.push({ ...detail, check });
  }
  if (checks.length > maxChecks) return { issue: 'checks' };
  return {
    options: {
      checks,
      ...(inspections.length && { inspections }),
      ...(profile.comparison && { comparison: profile.comparison }),
    },
  };
}

/** Only keep operations this task accepted. Extra checks must never enter an old task through a changed profile. */
export function retainedChecks(
  config: Config,
  name: string,
  url: string,
  target: TargetDefinition,
  fixed: Options,
): Project['checks'] | undefined {
  const grant = gitFeatures(config, name, url);
  const profile = lookup(grant?.profiles ?? {}, target.features ?? '');
  if (!profile || !sameRepository(profile.repository, target.repository) || !config.defaults.orchestrator)
    return undefined;
  if (fixed.comparison && !same(fixed.comparison, profile.comparison ?? null)) return undefined;
  const checks = [...(target.checks ?? [])];
  for (const { check, scope } of fixed.inspections ?? []) {
    const command = fixed.checks[check - 1];
    if (!command || !profile.inspections?.some((item) => item.scope === scope && same(item.command, command)))
      return undefined;
    if (!checks.some((item) => same(item, command))) checks.push(command);
  }
  return checks;
}

export function featureNames(
  project: Pick<Project, 'comparison' | 'inspections' | 'carry_corrections'>,
): ProjectFeatures {
  return {
    inspections: (project.inspections ?? []).map((item) => item.title),
    comparison: !!project.comparison,
    carry_corrections: !!project.carry_corrections,
  };
}

export function pageTargets(
  config: Config,
  {
    definition,
    input: { project },
    page_targets: selected = [],
  }: Pick<Task, 'definition' | 'input' | 'page_targets'>,
): Record<string, PageTarget> {
  if (!definition) {
    if (
      Object.hasOwn(config.registrations ?? {}, project) ||
      Object.hasOwn(config.registration_faults ?? {}, project)
    )
      return {};
    return lookup(config.projects, project)?.pages ?? {};
  }
  const pages = gitFeatures(config, project, definition.url)?.pages ?? {};
  return Object.fromEntries(Object.entries(pages).filter(([name]) => selected.includes(name)));
}
