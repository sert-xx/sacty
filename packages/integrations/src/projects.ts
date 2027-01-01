import type { ProjectReading, ProjectRefusal, Projects, ResolvedProject } from '@sacty/application/ports';
import { readDefinition } from '@sacty/config/definition';
import type { Config } from '@sacty/contracts/config';
import type { FixedDefinition } from '@sacty/contracts/project';
import { registeredUrl } from '@sacty/domain/project';
import { lookup } from '@sacty/system/worktree/files';

import type { OpenedProject } from './projects/access.js';
import { readGuidance } from './projects/guidance.js';
import { commitOf, readFiles, withRegistered } from './projects/open.js';
import type { ProjectOptions } from './projects/open.js';
import { judgeTargets, resolveTarget } from './projects/target.js';

export type { ProjectOptions } from './projects/open.js';

type Use<T> = (
  project: OpenedProject,
  fixed: FixedDefinition,
  warnings: string[],
) => Promise<T | ProjectRefusal>;

/** Reads the projects that Git defines. Nothing is kept between two calls. */
export function createProjects(options: ProjectOptions): Projects {
  return {
    read: (config, name, signal) =>
      withProject<ProjectReading>(options, config, name, signal, async (project, definition, warnings) => ({
        definition,
        warnings,
        ...judgeTargets(project),
        guidance: await readGuidance(project),
      })),
    resolve: (config, name, request, signal) =>
      withProject<ResolvedProject>(options, config, name, signal, async (project, definition) => {
        const target = await resolveTarget(project, request);
        if (target.fault !== undefined) return { fault: target.fault };
        const guidance = await readGuidance(project);
        if (guidance.fault !== undefined) return { fault: guidance.fault };
        const { environments, fetched, github, local, inspect_only } = judgeTargets(project);
        return {
          ...target,
          access: { environments, fetched, github, local, ...(inspect_only && { inspect_only }) },
          definition,
          guidance,
        };
      }),
  };
}

/** Only for a registration without a fault and a definition that can be used. */
async function withProject<T>(
  options: ProjectOptions,
  config: Config,
  name: string,
  signal: AbortSignal | undefined,
  use: Use<T>,
): Promise<T | ProjectRefusal> {
  const fault = lookup(config.registration_faults ?? {}, name);
  if (fault !== undefined) return { fault };
  const url = registeredUrl(config, name);
  if (url === undefined) {
    const message = `${name} は、Git の URL で登録したプロジェクトにありません。管理者が登録した名前を確認してください`;
    return { fault: { code: 'unregistered', message } };
  }
  return withRegistered<T>(options, { config, name, url }, signal, async (project) => {
    const { source } = project;
    const reading = readDefinition(name, await readFiles(source));
    if (reading.fault !== undefined) return { fault: reading.fault };
    const { definition, digest, warnings } = reading;
    const fixed: FixedDefinition = { url, commit: commitOf(source), digest, definition };
    return use({ ...project, definition }, fixed, warnings);
  });
}
