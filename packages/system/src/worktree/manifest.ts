import type { Source } from '@sacty/contracts/job';
import { validateSource } from '@sacty/domain/job/source';

export {
  describe as describeFile,
  index as createManifest,
  validateManifest,
  validCommit,
} from '@sacty/domain/job/source';

/** A remote source names a commit. A local one carries the files themselves. */
export function validSource(source: Source, remote: boolean): boolean {
  try {
    validateSource(source, remote);
    return true;
  } catch {
    return false;
  }
}
