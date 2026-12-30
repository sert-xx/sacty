import { digest } from '@sacty/contracts/digest';
import type { Result } from '@sacty/contracts/job';
import type { Pinned } from '@sacty/contracts/task';
import { chooseEnvironment, demoImage } from '@sacty/domain/project';

import { ApplicationError } from '../errors.js';
import { evidence, replacePin } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';
import type { Turn } from './turn.js';

/**
 * Adopts the choice of an environment and its context. The choice is only a
 * name: everything behind it was fixed at intake, and nothing else is read.
 */
export async function acceptChoice(
  _deps: Pick<Dependencies, never>,
  { task, pinned }: Turn,
  { choice }: Result,
): Promise<Transition> {
  const { environment: preparation, candidate } = task;
  const { selection } = pinned;
  if (selection === undefined || preparation === undefined || candidate !== undefined) {
    throw new ApplicationError('snapshot');
  }
  const chosen = choice && fixedChoice(pinned, choice.name);
  if (choice === undefined || chosen === undefined) {
    throw new ApplicationError('invalid', '提示した候補から選んでください');
  }

  const { option, pinned: settings } = chosen;
  const { image } = settings.backend;
  const next = structuredClone(task);
  next.input.environment = option.name;
  next.input.context = option.context;
  next.environment = {
    ...preparation,
    name: option.name,
    image,
    reason: choice.reason,
    chosen_by_orchestrator: true,
  };
  next.demo = demoImage(image);
  next.context_digest = digest(settings.context);
  if (settings.versions === undefined) delete next.context_versions;
  else next.context_versions = settings.versions;
  next.stage = selection.then;
  next.retries = 0;
  // The choice was made in another image and without the source.
  if (next.workspace !== undefined) next.workspace.retire = true;
  delete next.manifest_digest;

  const pin = replacePin(next, settings);
  const detail = `統括が ${option.name} と規約 ${option.context} を選択しました。${choice.reason}`;
  return finish(next, 'queued', { kind: 'selected', detail }, [pin, evidence('selection', choice)]);
}

function fixedChoice(pinned: Pinned, name: string): ReturnType<typeof chooseEnvironment> {
  try {
    return chooseEnvironment(pinned, name);
  } catch (error) {
    throw new ApplicationError('snapshot', undefined, { cause: error });
  }
}
