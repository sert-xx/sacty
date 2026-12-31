import type { Request } from '@sacty/contracts/job';

import { suppliedData } from './prompt/data.js';
import { environmentGuide } from './prompt/environment.js';
import { focus } from './prompt/focus.js';
import { handoff } from './prompt/handoff.js';
import { material } from './prompt/material.js';
import { role } from './prompt/roles.js';
import { requestSchema } from './prompt/schema.js';
import { unmetGuide } from './prompt/unmet.js';
import { viewpoints } from './prompt/viewpoints.js';

export { guideFiles, skillGuidePath, usesGuide } from './prompt/guide.js';
export { biomeBinary } from './prompt/implementation.js';
export { smallInventory } from './prompt/inventory.js';
export type { Inventory } from './prompt/inventory.js';
export { requestSchema } from './prompt/schema.js';

/**
 * The complete input of one worker. `guide` is the directory that holds the
 * guide files, and `inventory` describes the available sources. The reply
 * format comes last, after all of the untrusted data.
 */
export function prompt(request: Request, guide: string, inventory: string): string {
  return [
    role(request),
    environmentGuide(request),
    handoff(request),
    material(request, guide),
    viewpoints(request),
    unmetGuide(request),
    inventory,
    suppliedData(request, guide),
    focus(request),
    completion(request),
    '\n返答の形式\n',
    requestSchema(request),
  ].join('');
}

function completion({ agent, stage }: Request): string {
  if (agent?.provider !== 'claude') return '';
  const once = stage === 'implement' ? '変更に成功したファイルに同じ内容を再度書き込んではいけません。' : '';
  return `\n担当の作業が済んだら、直ちに StructuredOutput ツールを一度だけ呼び出して終了します。返答の JSON をファイルには書きません。${once}`;
}
