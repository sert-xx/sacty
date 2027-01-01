import { isApplicationError } from '@sacty/application/errors';
import type { Service } from '@sacty/application/service';
import type { ProjectFault } from '@sacty/contracts/project';
import type { ProjectCheck, ProjectPreview } from '@sacty/contracts/task';

export interface ProjectChecks {
  /** The outcome of the last preview since the start, by registered name. Only for display. */
  readonly latest: ReadonlyMap<string, ProjectCheck>;
  /** The same as the preview of the service, whether it succeeds or fails. */
  preview(name: string, signal: AbortSignal): Promise<ProjectPreview>;
}

/** Remembers what a preview has found, so that the list can show it without asking Git. */
export function trackChecks(
  service: Pick<Service, 'current' | 'previewProject'>,
  now: () => number = Date.now,
): ProjectChecks {
  const latest = new Map<string, ProjectCheck>();

  /** Otherwise, anyone could fill the memory with names that do not exist. */
  async function isRegistered(name: string, signal: AbortSignal): Promise<boolean> {
    try {
      const { config } = await service.current(signal);
      return Object.hasOwn(config.registrations ?? {}, name);
    } catch {
      return false;
    }
  }

  return {
    latest,
    async preview(name, signal) {
      try {
        const preview = await service.previewProject(name, signal);
        const { commit, definition } = preview;
        latest.set(name, { at: now(), title: definition.name, commit });
        return preview;
      } catch (error) {
        const fault = faultOf(error);
        if (fault !== undefined && (await isRegistered(name, signal))) latest.set(name, { at: now(), fault });
        throw error;
      }
    },
  };
}

/**
 * An interruption or an internal failure says nothing about the project. A
 * registration that is not permitted is found in the list without a preview.
 */
function faultOf(error: unknown): ProjectFault | undefined {
  if (isApplicationError(error, 'external')) return { code: 'unreachable', message: error.message };
  if (isApplicationError(error, 'scope')) return { code: 'invalid', message: error.message };
  return undefined;
}
