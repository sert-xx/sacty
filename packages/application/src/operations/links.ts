import type { Config } from '@sacty/contracts/config';
import type { ServiceGrant, ServiceInstruction, ServiceWork, ServiceReceipt } from '@sacty/contracts/services';
import type { Input, Task } from '@sacty/contracts/task';
import { serviceChoices, checkApiMethod } from '@sacty/domain/services';
import { ApplicationError } from '../errors.js';

function resolve(config: Config, input: Input, grants: ServiceGrant[], failure: 'sharing' | 'conflict') {
  const available = serviceChoices(config);
  const allowed = ['ask', 'plan', 'page', 'research', 'epic', 'research-epic'].includes(input.mode);
  if (!allowed || !grants.length || input.issue || new Set(grants.map((g) => g.name)).size !== grants.length)
    throw new ApplicationError(failure, 'この依頼で利用する外部サービスを確認してください');
  return grants.map(({ name, binding, write }): ServiceInstruction => {
    const choice = available.find(
      (c) => c.project === input.project && c.name === name && c.binding === binding,
    );
    if (!choice || (write && input.mode !== 'ask'))
      throw new ApplicationError(
        failure,
        '外部サービスの登録や更新許可が変わりました。依頼内容を確認してください',
      );
    return { project: input.project, name, url: choice.url, write };
  });
}

/** No platform traffic or credentials at intake. Only a person's explicit choices are pinned. */
export function captureServices(config: Config, input: Input, grants: ServiceGrant[]): ServiceWork {
  resolve(config, input, grants, 'conflict');
  return { grants };
}

/** Attempts after an interrupted write-capable invocation never inherit the write grant. */
export function currentServices(config: Config, task: Task, mode: string | undefined) {
  const work = task.service_work;
  if (!work || task.origin || task.member || task.audit_of || task.external_review || task.operation)
    throw new ApplicationError('sharing', 'この依頼に外部サービスの権限を引き継げません');
  if (
    work.attempt &&
    work.attempt !== task.active?.spec.id &&
    (!work.calls || work.calls.some((c) => c.method !== 'GET' && c.status === 0))
  )
    throw new ApplicationError(
      'sharing',
      '外部サービスの更新結果が不明です。再送せずに連携先を確認してください',
    );
  const writable = !work.closed && mode === 'ask' && (!work.attempt || work.attempt === task.active?.spec.id);
  return resolve(config, task.input, work.grants, 'sharing').map((s) => ({ ...s, write: s.write && writable }));
}

export function recordCalls(task: Task, calls: ServiceReceipt[] | undefined) {
  const work = task.service_work;
  if (!work || task.active?.spec.stage !== 'respond') {
    if (calls) throw new ApplicationError('invalid');
    return;
  }
  if (!calls) {
    if (work.attempt)
      throw new ApplicationError(
        'sharing',
        '外部サービスの利用記録を確認できません。再送せずに連携先を確認してください',
      );
    return;
  }
  for (const call of calls) {
    const grant = work.grants.find((g) => g.name === call.name);
    if (!grant || (call.status !== 0 && (call.status < 100 || call.status > 599)))
      throw new ApplicationError('invalid');
    try {
      checkApiMethod(call.method, !work.closed && grant.write && task.active?.spec.id === work.attempt);
    } catch {
      throw new ApplicationError('invalid', '外部サービスの利用記録が今回の許可と一致しません');
    }
  }
  const observed = calls.map((c) => (c.method !== 'GET' && c.status >= 500 ? { ...c, status: 0 } : c));
  work.calls =
    work.attempt && work.attempt !== task.active?.spec.id ? [...(work.calls ?? []), ...observed] : observed;
  // A definite rejection (for example 409) can be corrected within this attempt.
  // A lost response cannot. Never discard a valid answer merely because an earlier version conflicted.
  if (observed.some((c) => c.method !== 'GET' && c.status === 0))
    throw new ApplicationError(
      'sharing',
      '外部サービスの更新結果が不明です。再送せずに連携先を確認してください',
    );
}
