import type { ProjectReading, ProjectRefusal, ProjectRequest, ResolvedProject } from '@sacty/application/ports';
import { configuredGithub } from '@sacty/contracts/github';
import { validBranch } from '@sacty/config/load/location';
import { resolveProject } from '@sacty/config/load/project';
import { matchEnvironments, permitTarget } from '@sacty/config/permit';
import { chooseTarget } from '@sacty/config/target';
import type { Project } from '@sacty/contracts/config';
import { definitionFiles } from '@sacty/contracts/project';
import type { ProjectFault, TargetDefinition } from '@sacty/contracts/project';
import { compact } from '@sacty/domain/input/fields';
import { questionMode } from '@sacty/domain/policy';
import { targetOptions, type SelectionResult } from '@sacty/domain/project/features';

import { GitSourceError } from '../gitsource.js';
import { unify } from './access.js';
import type { OpenedProject } from './access.js';
import { faultOf } from './fault.js';

function featureFault(issue: NonNullable<SelectionResult['issue']>): ProjectFault {
  const reasons = {
    missing: '登録名と規約の URL に対応する機能がありません',
    repository: '機能の対象リポジトリが一致しません',
    checks: '機能の点検を合わせると検証件数が多すぎます',
    orchestrator: '統括が無効になっています',
  };
  return {
    code: 'forbidden',
    message: `${reasons[issue]}。運用者は git_access.features、編集者は repositories.yaml の features を確認してください`,
  };
}

type ResolvedTarget = Omit<ResolvedProject, 'definition' | 'guidance'>;

/**
 * The targets that a request cannot use now, and why, and the environments that
 * it can name for the others. What only lacks an environment is kept apart,
 * because `resolveTarget` still accepts a question about it. Git is not asked
 * about them.
 */
export function judgeTargets({
  name: projectName,
  config,
  definition,
  policy,
}: OpenedProject): Required<
  Pick<ProjectReading, 'faults' | 'read_only' | 'environments' | 'github' | 'fetched' | 'local'>
> &
  Pick<ProjectReading, 'inspect_only'> {
  const faults = { ...definition.faults };
  const read_only: Record<string, ProjectFault> = {};
  const environments: Record<string, string[]> = {};
  const github: Record<string, string> = {};
  const inspect_only: Record<string, string> = {};
  const fetched: string[] = [];
  const local: string[] = [];
  for (const [name, target] of Object.entries(definition.targets)) {
    const { checkout, fault } = permitTarget(target, policy);
    const granted = targetOptions(config, projectName, policy.registered, target);
    const matched = matchEnvironments(
      { ...target, checks: granted.options?.checks ?? [] },
      config.environments,
    );
    // A question reads the copy as well, so this does not depend on an environment.
    if (checkout !== undefined) local.push(name);
    if (fault !== undefined) faults[name] = fault;
    else if (granted.issue) read_only[name] = featureFault(granted.issue);
    else if (matched.fault !== undefined) read_only[name] = matched.fault;
    else {
      environments[name] = matched.environments;
      if (checkout === undefined) fetched.push(name);
    }
    if (fault === undefined) {
      const repository = configuredGithub(target.repository, config.git_access?.github_hosts);
      if (repository !== undefined) (Object.hasOwn(read_only, name) ? inspect_only : github)[name] = repository;
    }
  }
  return {
    faults,
    read_only,
    environments,
    github,
    fetched,
    local,
    ...(Object.keys(inspect_only).length && { inspect_only }),
  };
}

/** Decides what a request works on, in the form of a project in the settings. */
export async function resolveTarget(
  opened: OpenedProject,
  request: ProjectRequest,
): Promise<ResolvedTarget | ProjectRefusal> {
  const { config, definition, policy } = opened;
  const choice = chooseTarget(definition, request, config.git_access?.github_hosts);
  if (choice.fault !== undefined) return { fault: choice.fault };
  const { issue, target: name } = choice;
  if (name === undefined) return { project: resolveProject({ source: 'notes' }, config.defaults, '') };

  const target = definition.targets[name];
  const permitted = permitTarget(target, policy);
  if (permitted.fault !== undefined) return { fault: permitted.fault };
  // An answer only needs the base environment and runs no check. An inspection does.
  const questions = questionMode(request.mode);
  const asks = questions && request.mode !== 'inspect';
  const granted = asks ? undefined : targetOptions(config, opened.name, policy.registered, target);
  if (granted?.issue) return { fault: featureFault(granted.issue) };
  const matched = asks
    ? undefined
    : matchEnvironments({ ...target, checks: granted?.options.checks ?? [] }, config.environments);
  if (matched?.fault !== undefined) return { fault: matched.fault };

  const { checkout } = permitted;
  let version: { branch: string; commit?: string };
  try {
    version = await findVersion(opened, target, checkout);
  } catch (error) {
    return { fault: faultOf(error, `対象 ${name}`) };
  }
  const fields = compact<Partial<Project>>({
    source: checkout === undefined ? 'github' : 'local',
    path: checkout,
    branch: version.branch,
    github: configuredGithub(target.repository, config.git_access?.github_hosts),
    ...granted?.options,
    source_paths: target.source_paths,
    allowed_paths: target.allowed_paths,
    environments: matched?.environments,
    // The definition has no switch for it. Without it, a repair could undo an earlier one unnoticed.
    carry_corrections: (!questions && Boolean(config.defaults.orchestrator)) || undefined,
  });
  return compact<ResolvedTarget>({
    project: resolveProject(fields, config.defaults, ''),
    target: name,
    issue,
    commit: version.commit,
    excluded: matched?.excluded,
  });
}

/** Connects only to learn the branch or the commit. */
async function findVersion(
  { policy, sources }: OpenedProject,
  { branch: selected, repository: written }: TargetDefinition,
  checkout: string | undefined,
): Promise<{ branch: string; commit?: string }> {
  const repository = unify(written, policy);
  // Code next to the definition starts from the commit of the definition if both name one branch.
  const shared = repository === policy.registered && checkout === undefined;
  if (selected !== undefined && !shared) return { branch: selected };

  const ref = selected === undefined ? undefined : `refs/heads/${selected}`;
  const { origin } = await sources.open({ repository, ref });
  if (origin.kind === 'directory') throw new GitSourceError('local');
  const branch = origin.ref?.replace(/^refs\/heads\//, '') ?? '';
  if (!validBranch(branch)) {
    const advice = `既定ブランチを使えません。プロジェクトの編集者が ${definitionFiles.repositories} の branch を指定してください`;
    throw new GitSourceError('version', written, advice);
  }
  // The local copy can lack a commit that only the remote repository has.
  return checkout === undefined ? { branch, commit: origin.commit } : { branch };
}
