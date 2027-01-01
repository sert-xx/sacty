/**
 * Applies the prohibitions of a project to one request. What a rule means is
 * decided in the domain, because the controller has to judge a result alike.
 */
import type { Request } from '@sacty/contracts/job';
import { hides, projectAdvice, readProhibitions } from '@sacty/domain/job/prohibitions';

/** The CLI must not start, because a prohibition would not hold. The message is shown to people. */
export class ProhibitionError extends Error {
  constructor(reason: string) {
    const advice = projectAdvice([reason], '規約の Git で禁止を見直し、新しく依頼してください。');
    super(`規約の禁止を守れないため、この CLI では工程を始めません。${reason}${advice}`);
    this.name = 'ProhibitionError';
  }
}

/**
 * Leaves out the files that the worker must not see. The caller has to use the
 * result for the workspace, the prompt and the collection of changes alike.
 * Returns the same request if nothing is left out.
 */
export function withPermittedFiles(request: Request): Request {
  const prohibitions = readProhibitions(request);
  const entries = Object.entries(request.files);
  const permitted = entries.filter(([name]) => !hides(prohibitions, name));
  return permitted.length === entries.length ? request : { ...request, files: Object.fromEntries(permitted) };
}

/** The files of a patch without renames, so each name is the same on both sides. */
export function patchFiles(patch: string): string[] {
  const start = 'diff --git ';
  return patch
    .split('\n')
    .filter((row) => row.startsWith(start))
    .map((row) => {
      const both = row.slice(start.length);
      const name = both.slice(0, (both.length - 1) / 2);
      return name.startsWith('"') ? name.slice(3, -1).replace(/\\(.)/g, '$1') : name.slice(2);
    });
}
