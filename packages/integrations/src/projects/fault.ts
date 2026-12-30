import type { ProjectFault, ProjectFaultCode } from '@sacty/contracts/project';

import { GitSourceError } from '../gitsource.js';
import type { GitSourceFailure } from '../gitsource.js';

/** Nobody has to correct the definition after these. */
const connectionFailures: ReadonlySet<GitSourceFailure> = new Set<GitSourceFailure>([
  'login',
  'host_key',
  'missing',
  'repository',
  'unreachable',
  'timeout',
  'cancelled',
  'git',
]);

const languageErrors = [TypeError, RangeError, ReferenceError, SyntaxError];

/**
 * Explains why something could not be read. Git and the composition write their
 * messages for people. Any other error is not a fault of the project, so it is
 * thrown again.
 */
export function faultOf(error: unknown, subject: string): ProjectFault {
  if (error instanceof GitSourceError) {
    return { code: codeOf(error.code), message: `${subject}を読み取れません。${error.message}` };
  }
  const foreign = !(error instanceof Error) || 'code' in error;
  if (foreign || languageErrors.some((type) => error instanceof type)) throw error;
  return { code: 'invalid', message: `${subject}に不備があります。${error.message}` };
}

function codeOf(failure: GitSourceFailure): ProjectFaultCode {
  if (failure === 'denied') return 'forbidden';
  return connectionFailures.has(failure) ? 'unreachable' : 'invalid';
}
