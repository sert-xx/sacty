import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { invalid } from './extra/arguments.js';

/** The programs that are installed in the same directory as this one. */
export type Sibling = 'sacty-control' | 'sacty-manager';

/**
 * Continues as another program instead of starting a child. The process ID
 * stays the same, so every signal arrives exactly once and no child can be left
 * behind.
 */
export async function continueAs(
  directory: string,
  program: Sibling,
  args: readonly string[],
  signal: AbortSignal,
): Promise<never> {
  const file = join(directory, program);
  // A failure after the replacement has begun could no longer be explained.
  const info = await stat(file).catch(() => undefined);
  if (info?.isFile() !== true) {
    throw invalid(
      `${program} が見つかりません。sacty-v2 と同じ版を、同じディレクトリに置いてください。別の場所から起動するときは、sacty-v2 をコピーせず、シンボリックリンクを作ってください`,
    );
  }
  if (process.execve === undefined) {
    throw invalid(`この環境では ${program} を続けて起動できません。${program} を直接起動してください`);
  }
  signal.throwIfAborted();
  return process.execve(process.execPath, [process.execPath, file, ...args], variablesFor(program));
}

/** Only the control process calculates amounts, and the prices of a contract can be confidential. */
const controlOnly: readonly string[] = ['SACTY_PRICING_FILE', 'SACTY_PRICING_JSON'];

/** The manager keeps all others, because its settings can refer to a variable of any name. */
function variablesFor(program: Sibling): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || (program === 'sacty-manager' && controlOnly.includes(name))) continue;
    variables[name] = value;
  }
  return variables;
}
