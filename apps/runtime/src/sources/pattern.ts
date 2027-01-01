import { createContext, Script } from 'node:vm';

import { LookupError } from './query.js';

const call = new Script('run()');

/** Accepts a leading (?i) to ignore case. Never guesses the meaning of an escape. */
export function compilePattern(pattern: string): RegExp {
  const ignoreCase = pattern.startsWith('(?i)');
  const source = ignoreCase ? pattern.slice(4) : pattern;
  const flags = ignoreCase ? 'i' : '';
  try {
    return new RegExp(source, `${flags}u`);
  } catch {
    // Unicode mode rejects a bare brace and needless escapes such as \-, both
    // common when searching code. The older mode accepts them, but would also
    // read unsupported escapes such as \A or \p{Han} as plain letters.
    if (/\\[^\W_bBdDsSwWnrtfv]/.test(source)) throw new LookupError('invalid pattern');
  }
  try {
    return new RegExp(source, flags);
  } catch {
    throw new LookupError('invalid pattern');
  }
}

/**
 * Stops a pattern that backtracks without end, which would block the server for
 * the rest of the stage. Only the engine can interrupt a running match. This is
 * a time limit and not a sandbox: the callback is trusted code.
 */
export function limitTime(run: () => string, timeout = 5000): string {
  let result = '';
  const context = createContext({
    run: () => {
      result = run();
    },
  });
  try {
    call.runInContext(context, { timeout });
  } catch (error) {
    // The error can belong to the other context, so instanceof is not reliable.
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
        throw new LookupError('pattern takes too long. Use a simpler one');
      }
    }
    throw error;
  }
  return result;
}
