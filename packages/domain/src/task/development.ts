import type { DevelopmentKind, DevelopmentRequest, Task } from '@sacty/contracts/task';
import { namePattern } from '@sacty/contracts/config';
import { sameRepository } from '@sacty/contracts/git-url';
import { checkRevision, compact, confirmed } from '../input/fields.js';
import { integer, shape, text } from '../policy/shape.js';
import { inScope } from '../worktree.js';

const request = shape<DevelopmentRequest>(
  { revision: integer },
  { target: text, environment: text, backend: text, preview: text },
);

/** No free-form commands, destinations, mode, credentials or actor in this operation. */
export function developmentRequest(value: unknown): DevelopmentRequest {
  if (!request(value)) throw new Error('作業条件の項目と値の形式を確認してください');
  const { revision, target, backend, environment, preview } = value;
  checkRevision(revision);
  for (const name of [target, backend, environment]) {
    if (name !== undefined && !namePattern.test(name))
      throw new Error('対象、実行先、作業環境は登録名で指定してください');
  }
  return compact({ revision, target, backend, environment, preview: confirmed(preview) });
}

/** The first confirmed plan is the last output at the initial handoff. Only its successors rely on it. */
export function stoppedProposal(
  { development, outputs = [] }: Pick<Task, 'development' | 'outputs'>,
  ref?: string,
): boolean {
  if (development?.conditions.kind !== 'plan') return false;
  const first = development.origins[0]?.refs.at(-1);
  let used = false;
  for (const output of outputs) {
    if (output.ref === first) used = true;
    if (used && output.kind === 'plan' && output.withdrawn) return true;
    if (output.ref === ref) break;
  }
  return false;
}

/** Only consultations without a live worker or any implementation can be bound. */
export function developmentKind(task: Task): DevelopmentKind | undefined {
  if (task.member || task.bundle) return undefined;
  if (task.external_review || task.repair_pull) return undefined;
  const { definition, created_by, stage, state, environment, development, outputs = [] } = task;
  const stopped =
    state === 'blocked' &&
    development?.conditions.kind === 'plan' &&
    task.problem &&
    task.problem.code !== 'snapshot';
  if (
    !definition ||
    !created_by ||
    !task.pin_digest ||
    stage !== 'respond' ||
    task.unmet ||
    (task.problem && !stopped) ||
    task.active ||
    task.workspace ||
    task.peers?.length ||
    task.candidate ||
    task.published_url ||
    task.study ||
    task.page_pending ||
    task.amendments?.length ||
    task.sent_back?.length ||
    task.pr_previous ||
    (environment && !development) ||
    stoppedProposal(task) ||
    outputs.at(-1)?.withdrawn
  )
    return undefined;
  if ((state === 'proposal' || stopped) && task.brief) return 'plan';
  if (!environment && state === 'delivered' && outputs.at(-1)?.kind === 'inspect') return 'inspect';
  return undefined;
}

/** Keep a personal restriction across refreshes. For older records its effective scope is the upper bound. */
export function continuedPaths(
  { requested_paths: requested, input }: Pick<Task, 'requested_paths' | 'input'>,
  allowed?: string[],
): string[] | undefined {
  const limit = requested === undefined ? input.allowed_paths : requested;
  if (!limit?.length) return undefined;
  if (!allowed?.length) return limit;
  return [
    ...new Set([
      ...limit.filter((path) => inScope(path, allowed)),
      ...allowed.filter((path) => inScope(path, limit)),
    ]),
  ];
}

/** A narrow exception to immutable intake fields. The save still checks identity and revision. */
export function canBind(before: Task, after: Task): boolean {
  const kind = developmentKind(before);
  const { development, definition, input } = after;
  if (
    !kind ||
    !definition ||
    !before.definition ||
    !development ||
    development.revision !== before.revision + 1 ||
    development.conditions.kind !== kind ||
    !after.environment ||
    !input.target ||
    input.target !== development.conditions.target ||
    (before.input.target && before.input.target !== input.target) ||
    !sameRepository(before.definition.url, definition.url) ||
    after.pin_revision !== development.revision ||
    after.active ||
    after.workspace ||
    after.peers?.length ||
    after.candidate ||
    after.published_url
  )
    return false;
  if (kind === 'inspect')
    return after.stage === 'verify' && after.inspecting === true && after.state === 'queued';
  return (
    after.stage === 'respond' &&
    after.preference === 'plan' &&
    (after.state === 'queued' || after.state === 'proposal')
  );
}
