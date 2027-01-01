import type {
  Bundle,
  BoundVersion,
  BundleView,
  CombinationView,
  TargetProgress,
} from '@sacty/contracts/bundles';
import { digest } from '@sacty/contracts/digest';
import type { Task } from '@sacty/contracts/task';
import { failedChecks } from '../verification/checks.js';
import { verified } from '../task/version.js';
import { stopped } from '../task/revision.js';
import { membersInOrder, coverage } from './plan.js';

export function proposalSeal(tasks: Task[]): string {
  return digest(
    tasks.map(({ id, member, base, brief, outputs, environment, pin_digest, input }) => ({
      id,
      member,
      base,
      brief,
      outputs,
      environment,
      pin_digest,
      input,
    })),
  );
}

export function prepared(task: Task): boolean {
  return task.member?.role === 'reference'
    ? task.state === 'delivered' &&
        !!task.outputs?.some((o) => o.kind === 'research' && !o.withdrawn && !o.holds?.length)
    : task.state === 'proposal' && !!task.brief && !task.unmet && !stopped(task);
}

export function validCandidate(task: Task): boolean {
  if (task.member?.role === 'reference') return prepared(task);
  return (
    ['ready', 'approved', 'publishing', 'published'].includes(task.state) &&
    verified(task) &&
    !stopped(task) &&
    !task.problem &&
    (task.pr_status === 'merged' || !task.pr_watch_failed) &&
    !['changed', 'closed'].includes(task.pr_status ?? '') &&
    (task.state !== 'published' || (!!task.pr_head && !!task.published_url && !!task.pr_status))
  );
}

export function binding(bundle: Bundle, name: string, tasks: Task[]) {
  const test = bundle.combinations[name];
  if (!test) return;
  const versions: BoundVersion[] = [];
  for (const target of test.targets) {
    const task = tasks.find((t) => t.input.target === target);
    if (!task || (task.member?.role === 'reference' ? !prepared(task) : !verified(task) || stopped(task)))
      return;
    versions.push({
      target,
      base: task.base,
      ...(task.candidate ? { candidate: task.candidate.id, digest: task.candidate.digest } : {}),
    });
  }
  return { key: digest({ test, name, versions, runner: bundle.runners?.[name] }), versions };
}

export function combinationView(bundle: Bundle, tasks: Task[], name: string): CombinationView {
  const test = bundle.combinations[name];
  if (!test) throw new Error('組み合わせの登録がありません');
  const current = binding(bundle, name, tasks);
  const last = bundle.results.findLast((result) => result.name === name);
  const running = bundle.pending?.name === name || bundle.retry === name;
  let status: CombinationView['status'] = running
    ? 'checking'
    : !last
      ? 'waiting'
      : current?.key === last.key
        ? last.status
        : 'stale';
  if (last && current && status === 'pass') {
    try {
      if (
        !bundle.runners?.[name] ||
        bundle.runners[name].image !== last.image ||
        digest(current.versions) !== digest(last.versions) ||
        failedChecks(test.checks, last.checks, false).length
      )
        status = 'unavailable';
    } catch {
      status = 'unavailable';
    }
  }
  return { ...test, name, status, last };
}

export function summarize(bundle: Bundle, tasks: Task[]): BundleView {
  const targets: TargetProgress[] = bundle.members.map((item) => {
    const task = tasks.find((t) => t.id === item.id);
    if (!task) throw new Error('一括依頼の対象を取得できません');
    const { state, stage, revision, candidate, pr_head, pr_status, published_url, environment, agent_names } =
      task;
    return {
      ...item,
      state,
      stage,
      revision,
      environment: environment?.name ?? item.environment,
      agent:
        task.active?.agent?.model ??
        task.attempts?.at(-1)?.agent?.model ??
        agent_names[item.role === 'change' ? 'implement' : 'respond'],
      image: environment?.resolved?.id ?? task.base_image?.id,
      verified: validCandidate(task),
      changed: candidate?.digest,
      head: pr_head,
      url: published_url,
      status: pr_status,
      problem: task.problem?.message,
      proposal: task.brief,
      summary: candidate?.summary ?? task.outputs?.at(-1)?.title,
      checks: task.checks?.length ?? 0,
    };
  });
  const order = bundle.approval?.order ?? membersInOrder(targets);
  const tests = Object.keys(bundle.combinations).map((name) => combinationView(bundle, tasks, name));
  const blockers: string[] = [];
  if (bundle.stopping) blockers.push('一括依頼を停止しました。作成済みの PR は GitHub で確認してください');
  const missing = coverage(bundle.members, bundle.combinations);
  if (missing) blockers.push(missing);
  for (const target of targets) {
    const task = tasks.find((t) => t.id === target.id);
    if (!task) continue;
    if (
      target.state === 'blocked' ||
      target.problem ||
      (task.pr_watch_failed && task.pr_status !== 'merged') ||
      task.unmet ||
      stopped(task) ||
      target.status === 'closed' ||
      target.status === 'changed' ||
      (task.pr_feed?.ci === 'failure' && task.pr_status !== 'merged')
    ) {
      blockers.push(target.target + ' の状況を確認してください');
    }
  }
  for (const t of tests)
    if (t.required && ['fail', 'unavailable'].includes(t.status))
      blockers.push(t.name + ' の必須検証が未合格です');
  const complete =
    Boolean(bundle.approval) &&
    blockers.length === 0 &&
    targets.every((t) => t.verified) &&
    tests.every((t) => !t.required || t.status === 'pass');
  const changes = targets.filter((t) => t.role === 'change');
  const merged = changes.filter((t) => t.state === 'published' && t.status === 'merged').length;
  const next =
    complete && changes.every((t) => t.state === 'published')
      ? order.find((name) => changes.some((t) => t.target === name && t.status === 'open'))
      : undefined;
  return { targets, tests, order, next, merged, verified: complete, blockers };
}

export function done(view: BundleView): boolean {
  if (!view.verified || view.tests.some((t) => ['waiting', 'checking', 'stale'].includes(t.status)))
    return false;
  return view.targets
    .filter((t) => t.role === 'change')
    .every(
      (t) =>
        t.verified &&
        ((t.state === 'published' && t.status === 'merged') || (t.state === 'approved' && !t.url)),
    );
}
