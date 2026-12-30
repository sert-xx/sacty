import type { ProviderName } from '@sacty/contracts/config';
import type { Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import type { RunResult } from '@sacty/system/process';

import { decodeAnswer } from './decode/answer.js';
import { claudeTurn } from './decode/claude.js';
import { classify } from './decode/classify.js';
import { codexTurn } from './decode/codex.js';
import { malformed, type Turn } from './decode/turn.js';

export { classify } from './decode/classify.js';

type TurnReader = (out: RunResult, last: string) => Promise<Turn>;

const readers: Readonly<Record<ProviderName, TurnReader>> = { claude: claudeTurn, codex: codexTurn };

/**
 * Turns the output of a CLI into the result of the stage. A rejected answer
 * still used its tokens, so the result always carries the reported usage.
 * `pack` holds the files of the packed skills that the material names. Without
 * it, an answer cannot cite them.
 */
export async function decodeAgent(
  request: Request,
  out: RunResult,
  last: string,
  pack?: Files,
): Promise<Result> {
  const { provider } = request.agent;
  if (provider === '') return malformed();
  const turn = await readers[provider](out, last);
  return { ...decodeTurn(request, out, turn, pack), usage: turn.usage };
}

function decodeTurn(request: Request, out: RunResult, turn: Turn, pack: Files | undefined): Result {
  // A command that failed or lost output has no result, whatever it printed.
  if (out.code !== 0 || out.truncated === true) return classify(out);
  return 'answer' in turn ? decodeAnswer(request, turn.answer, pack) : turn.failure;
}
