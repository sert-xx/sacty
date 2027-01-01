import type { Rule, Schedule } from '@sacty/contracts/automation';
import type { Creator } from '@sacty/contracts/task';
import type { Dependencies } from '../service.js';
import { ApplicationError } from '../errors.js';
import { openRequest } from '../intake/open.js';
import { binding, accept, controller, finished, scheduleRequest } from './requests.js';
import { log } from './registry.js';

export async function scheduleBinding(
  deps: Dependencies,
  rule: Schedule,
  signal?: AbortSignal,
): Promise<string> {
  const settings = await deps.settings(signal);
  const opened = await openRequest(deps, settings.config, scheduleRequest(rule), signal);
  return binding(opened, settings.config.registrations?.[rule.project]);
}
export function claimedKey(rule: Rule) {
  const { slot, manual } = rule.claim ?? {};
  if (slot === undefined) return;
  return 'slot/' + rule.id + '/' + (manual ? 'test/' : '') + String(slot);
}

export async function runSchedule(
  deps: Dependencies,
  rule: Rule,
  spec: Schedule,
  now: number,
  by: Creator | undefined,
  signal?: AbortSignal,
) {
  const { slot, manual } = rule.claim ?? {};
  const key = claimedKey(rule);
  if (slot === undefined || !key) throw new ApplicationError('snapshot');
  if (rule.interrupted) {
    const earlier = await deps.tasks.find(rule.interrupted);
    if (earlier) rule.latest = earlier.task.id;
    delete rule.interrupted;
  }
  const label = (manual ? '試行 ' : '') + new Date(slot).toISOString();
  const old = await deps.tasks.find(key);
  if (!old && rule.latest && !finished((await deps.tasks.get(rule.latest)).task)) {
    log(rule, {
      key: label,
      status: 'skipped',
      at: now,
      task: rule.latest,
      detail: '前回の依頼が未完了です',
      actor: by,
    });
    return;
  }
  const task =
    old?.task ??
    (await accept(
      deps,
      key,
      scheduleRequest(spec),
      { kind: 'schedule', rule: rule.id, slot },
      manual && by ? by : controller(rule),
      signal,
      rule.source,
      rule,
    ));
  rule.latest = task.id;
  log(rule, {
    key: label,
    status: 'accepted',
    at: now,
    task: task.id,
    detail: manual ? '試行を受け付けました' : '定期依頼を受け付けました',
    actor: by,
  });
}
