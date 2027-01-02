import type { ProviderName } from '@sacty/contracts/config';
import type { Request, Result } from '@sacty/contracts/job';
import type { Files } from '@sacty/contracts/worktree';
import { fail } from '@sacty/domain/job';
import type { RunResult } from '@sacty/system/process';

import { receipts } from './api/session.js';
import { decodeAnswer } from './decode/answer.js';
import { claudeTurn } from './decode/claude.js';
import { classify } from './decode/classify.js';
import { codexTurn } from './decode/codex.js';
import { providerFault } from './decode/fault.js';
import { usedOtherModel } from './decode/model.js';
import { malformed, type Turn } from './decode/turn.js';

export { classify } from './decode/classify.js';

type TurnReader = (request: Request, out: RunResult, last: string) => Promise<Turn>;

const readers: Readonly<Record<ProviderName, TurnReader>> = {
  claude: ({ credential }, out) => claudeTurn(out, credential?.mode),
  codex: ({ agent }, out, last) => codexTurn(out, last, agent.provider === '' ? undefined : agent.model),
};

/**
 * Turns the output of a CLI into the result of the stage. A rejected answer
 * still used its tokens, so the result always carries the reported usage. Its
 * details quote the CLI, so the caller has to look for a credential in them.
 * `pack` holds the files of the packed skills that the material names. Without
 * it, an answer cannot cite them.
 */
export async function decodeAgent(
  request: Request,
  out: RunResult,
  last: string,
  pack?: Files,
): Promise<Result> {
  const { agent } = request;
  if (agent.provider === '') return malformed();
  const turn = await readers[agent.provider](request, out, last);
  const { usage, details } = turn;
  const asking = request.usage_details === true;
  const calls = request.input.services ? await receipts(request.id) : undefined;
  return { ...decodeTurn(request, out, turn, pack, calls), usage: asking ? { ...usage, details } : usage };
}

function decodeTurn(
  request: Request,
  out: RunResult,
  turn: Turn,
  pack: Files | undefined,
  calls?: Result['service_calls'],
): Result {
  // A command that failed or lost output has no result, whatever it printed.
  if (out.code !== 0 || out.truncated === true) return providerFault(request, out, pack) ?? classify(out);
  if ('failure' in turn) return turn.failure;
  // Nobody has permitted that model for this role. It is no outage of the provider either.
  if (usedOtherModel(request, out)) {
    return fail(
      'unexpected_model',
      '指定と異なるモデルが使われたため、成果を採用していません。提供元からの通知と、指定のモデルを使えるかを確認してください。',
    );
  }
  return decodeAnswer(request, turn.answer, pack, calls);
}
