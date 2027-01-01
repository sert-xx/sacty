import type { Advice, Audit, Concern } from '@sacty/contracts/audit';
import { digest, newId } from '@sacty/contracts/digest';
import type { Pinned, Task } from '@sacty/contracts/task';
import { costSummary } from '@sacty/domain/pricing';
import { currentGrant } from '@sacty/domain/project';
import { shorten } from '@sacty/domain/task';
import { ApplicationError } from '../errors.js';
import { cleanUp, stop } from '../decisions/progress.js';
import { evidence } from '../evidence.js';
import { readArtifact } from '../outputs.js';
import { confirmPermission } from '../permission.js';
import type { Dependencies } from '../service.js';
import type { NewTask } from '../tasks.js';

type Readers = Pick<Dependencies, 'tasks' | 'settings' | 'now'>;

const labels: Record<Concern, string> = {
  changed: '承認・公開時と納品時で対象が一致しない',
  unchecked: '納品した差分と成功した検証記録を照合できない',
  unanswered: '採用した修正の扱いを最終判断で確認できない',
  repeated_return: '同じ差分が繰り返し差し戻された',
  repeated_failure: '同じ失敗の記録が複数回ある',
  partial_delivery: '一括依頼の一部だけ適用されている',
  combination: '納品した組み合わせの検証が未達',
  incident: '利用者から納品後の不具合報告があった',
};

/** A small fixed vocabulary. Never send the issue, free-form reports, logs or provider responses. */
export function analysisInput(audit: Audit): string {
  const reports = audit.reports ?? [];
  const owners = [
    ...new Set(
      [...(audit.scan?.findings ?? []), ...reports, ...(audit.scan?.evidence ?? [])].map((f) => f.task),
    ),
  ];
  const subject = (task: string) => (owners.length > 1 ? '対象 ' + (owners.indexOf(task) + 1) + '　' : '');
  const items = (audit.scan?.findings ?? []).map(
    ({ code, ref, revision, task }) =>
      subject(task) + labels[code] + (ref ? '（' + ref + '）' : revision ? '（版 ' + revision + '）' : ''),
  );
  // Only system-issued record numbers. Names and the free-form body stay with the report.
  const source = (t: { task: string; ref?: string; prior_check?: true }) =>
    t.ref && /^(?:decision-[1-9][0-9]*|check-[1-9][0-9]*-[1-9][0-9]*)$/.test(t.ref)
      ? subject(t.task) + t.ref + (t.prior_check ? '（同じ差分の前回納品以前の記録）' : '')
      : '';
  if (reports.length) {
    const cited = [...new Set(reports.map(source).filter(Boolean))].slice(-4);
    items.unshift(
      labels.incident +
        '（' +
        reports.length +
        ' 件）' +
        (cited.length ? '。関連付けた原典番号 ' + cited.join('、') : ''),
    );
    const evidence = (audit.scan?.evidence ?? []).map(source).filter(Boolean).slice(0, 6);
    if (evidence.length)
      items.push('納品時に記録された検証・判断の番号 ' + evidence.join('、') + '。内容は未共有です。');
    if (audit.scan?.evidence.some((item) => item.prior_check))
      items.push(
        '前回以前の検証の利用だけで不備と断定せず、今回の報告条件をその時点で試していたかを確認します。',
      );
  }
  if (items.length > 12)
    items.splice(11, items.length - 11, 'ほか ' + (items.length - 11) + ' 件は省略されています');
  return [
    '納品後の工程の振り返りです。ファイル操作・変更・外部へのアクセスは禁止です。',
    '確認済みの兆候だけを材料に、reason に原因の仮説とその限界、answer に担当者が次回実行できる再現条件の確かめ方と予防策を各1〜2文で示してください。',
    '参照できた原典番号は文中にそのまま示し、確認できない点を unknowns に書いてください。業務内容や事実を推測で補わないでください。利用者報告の本文は共有されません。原典番号から内容を推測せず、どの記録と何を突き合わせるかを具体化します。',
    ...items.slice(0, 12),
  ].join('\n');
}

function childKey({ task, delivery, advice }: Audit) {
  return 'member/' + task + '/audit/' + delivery.revision + '/' + advice?.attempt;
}

export async function analysisTask(
  deps: Readers,
  audit: Audit,
  root: Task,
  signal: AbortSignal,
): Promise<Task> {
  const key = childKey(audit);
  const known = await deps.tasks.find(key);
  if (known) {
    const ref = known.task.audit_of;
    if (ref?.task !== root.id || ref.delivery !== audit.delivery.revision)
      throw new ApplicationError('snapshot');
    return known.task;
  }
  if (audit.advice?.state === 'releasing') throw new ApplicationError('snapshot');
  if (root.delivery?.revision !== audit.delivery.revision) throw new ApplicationError('action');
  const source = await deps.tasks.pinned(root);
  const settings = await confirmPermission(deps, root, source, signal);
  const name = root.agent_names.decide;
  if (!name || !source.roles.decide) throw new ApplicationError('scope');
  // Keep the grant and the two pinned connections. Neither the original repository nor its
  // instructions enter this fresh, notes-only session.
  const { project, backend, target, context } = root.input;
  const input: Task['input'] = {
    project,
    backend,
    target,
    context,
    allowed_paths: root.input.allowed_paths,
    title: '納品後の振り返り',
    request: analysisInput(audit),
    mode: 'research',
    lenses: [],
  };
  const forGrant = { ...root, input, stage: 'respond' as const, environment: undefined };
  const grant = currentGrant(forGrant, { ...source, environment: undefined }, settings);
  if (!grant) throw new ApplicationError('scope');
  const pinned: Pinned = {
    context: {},
    versions: [],
    definition: source.definition,
    context_origins: source.context_origins,
    context_anonymous: source.context_anonymous,
    backend: grant.backend,
    timeout: source.timeout,
    project: { ...source.project, checks: [], discovery: false, carry_corrections: false },
    roles: { decide: source.roles.decide, respond: source.roles.decide },
    alternates: source.alternates?.decide
      ? { decide: source.alternates.decide, respond: source.alternates.decide }
      : undefined,
  };
  const created: NewTask = {
    id: newId(),
    created_by: { source: 'automation', id: 'audit', name: '完了監査' },
    audit_of: { task: root.id, delivery: audit.delivery.revision, reports: audit.reports?.length ?? 0 },
    input,
    definition: root.definition,
    state: 'queued',
    stage: 'respond',
    base: digest(input),
    excluded: 0,
    source_digest: digest({}),
    pin_digest: digest(pinned),
    settings_revision: root.settings_revision,
    context_digest: digest({}),
    notes_only: true,
    branch: root.branch,
    demo: root.demo,
    agent_names: { respond: name, decide: name },
    max_reworks: 0,
    reworks: 0,
    retries: 0,
    runs: 0,
    usage: { input_tokens: 0, output_tokens: 0 },
    attempts: [],
    traffic: { loads: 0, files: 0, source_bytes: 0, sent_bytes: 0, received_bytes: 0 },
  };
  signal.throwIfAborted();
  const result = await deps.tasks.create({ key, input_hash: digest([key, audit.delivery.version]) }, created, {
    event: { kind: 'created', detail: '当時の記録にある兆候だけを調べます' },
    objects: [evidence('pin', pinned), evidence('base', {})],
  });
  return result.task;
}

/** Cleanup can be retried by the owner of the audit. Never start another model on this path. */
export async function releaseChild(deps: Readers, child: Task, audit: Audit) {
  const release = audit.advice?.release;
  if (
    !release ||
    child.audit_cleanup === release.revision ||
    child.state !== 'blocked' ||
    (!child.active && !child.workspace)
  )
    return false;
  const stored = await deps.tasks.get(child.id);
  if (stored.task.revision !== child.revision) return false;
  const next = structuredClone(child);
  next.audit_cleanup = release.revision;
  const operation = { task: child, next };
  // A successful answer may already be durable. Only remove its environment in that case.
  const { detail } =
    child.after === 'delivered'
      ? cleanUp({ ...operation, action: { kind: 'cleanup', revision: child.revision } })
      : stop({ ...operation, action: { kind: 'cancel', revision: child.revision } });
  await deps.tasks.save(stored, next, { by: release.by, event: { kind: 'audit_cleanup', detail } });
  return true;
}

export async function outcome(deps: Readers, task: Task, attempt: number): Promise<Advice | undefined> {
  if (['queued', 'running', 'cleaning', 'stopping'].includes(task.state)) return;
  const result: Advice = {
    attempt,
    state: task.active || task.workspace ? 'cleanup' : 'failed',
    reportCount: task.audit_of?.reports,
    at: deps.now(),
    cost: costSummary(task.attempts ?? []),
  };
  const artifact = task.outputs?.at(-1);
  if (task.state !== 'delivered' || !artifact) return result;
  const { content } = await readArtifact(deps, task, artifact);
  if (!content.reason.trim() || !content.answer.trim()) return result;
  return {
    ...result,
    state: 'received',
    cause: shorten(content.reason, 500),
    improvement: shorten(content.answer, 800),
    limits: content.unknowns.slice(0, 4).map((item) => shorten(item, 240)),
  };
}
