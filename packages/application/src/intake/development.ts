import { digest, sha256 } from '@sacty/contracts/digest';
import { sameRepository } from '@sacty/contracts/git-url';
import { isStoreError, type Object as StoredObject } from '@sacty/contracts/store';
import type {
  AnswerOrigin,
  ChangedCondition,
  DevelopmentConditions,
  DevelopmentKind,
  DevelopmentPreview,
  DevelopmentRequest,
  Pinned,
  Task,
} from '@sacty/contracts/task';
import { compact } from '@sacty/domain/input/fields';
import { fixedTarget } from '@sacty/domain/project';
import { same } from '@sacty/domain/project/compare';
import { recordedCommand } from '@sacty/domain/project/inspection';
import { recipientsOf } from '@sacty/domain/recipients';
import { continuedPaths, developmentKind, developmentRequest } from '@sacty/domain/task/development';

import { implementationNotice } from '../cli-fit.js';
import { ApplicationError, callPort, checkInput } from '../errors.js';
import { replacePin } from '../evidence.js';
import { checkSources } from '../outputs.js';
import { confirmPermission } from '../permission.js';
import type { Settings } from '../ports.js';
import { layerNotices } from '../projects.js';
import type { Dependencies, Service } from '../service.js';
import type { NewTask } from '../tasks.js';
import { openRequest } from './open.js';
import { prepareTask } from './prepare.js';

type Ports = Pick<Dependencies, 'tasks' | 'settings' | 'sources' | 'contexts' | 'github' | 'projects'> & {
  store: Pick<Dependencies['store'], 'object'>;
};
type Prepared = Awaited<ReturnType<typeof prepareTask>>;
type Confirmation = { ready: Prepared; preview: DevelopmentPreview; proof: string };

const changed =
  '作業対象、コード、規約、検証または公開先が変わりました。作業条件の変更点を確認し直してください';
const unavailable = 'この依頼は作業条件を変更できません。現在の状態と提案を確認してください';

/** The entire flow, including the second reading for an approval, uses the usual Git intake. */
export function createDevelopment(deps: Ports): Pick<Service, 'develop'> & {
  confirmDevelopment(task: Task, settings: Settings, signal?: AbortSignal): Promise<void>;
} {
  /** No state is written and no worker is started here. */
  async function prepare(
    task: Task,
    request: DevelopmentRequest,
    settings: Settings,
    signal?: AbortSignal,
  ): Promise<Confirmation> {
    const kind = developmentKind(task);
    const { input, created_by, definition } = task;
    if (!kind || !created_by || !definition) throw new ApplicationError('action', unavailable);
    const target = request.target ?? input.target;
    if (!target) throw new ApplicationError('invalid', '作業対象を候補から選んでください');
    if (input.target && target !== input.target)
      throw new ApplicationError('scope', 'この依頼で確認した作業対象は変更できません');
    const { config } = settings;
    if (!config.defaults.orchestrator) throw new ApplicationError('scope', 'この相談の続きには統括が必要です');
    await checkSources({ tasks: deps.tasks, settings: async () => settings }, task, signal);
    const prior = await deps.tasks.pinned(task);
    // Do not re-import an issue, its author or its possibly edited text.
    const opened = await openRequest(
      deps,
      config,
      compact({
        project: input.project,
        target,
        mode: kind,
        title: input.title,
        request: input.request,
        criteria: input.criteria,
        from: input.from,
        lenses: input.lenses,
        allowed_paths: undefined,
        backend: request.backend ?? input.backend,
        environment: request.environment ?? input.environment,
      }),
      signal,
    );
    const fixed = opened.place.registered?.definition;
    const original = fixedTarget(task, prior);
    const selected = fixed?.definition.targets[target];
    if (
      !fixed ||
      !selected ||
      !sameRepository(fixed.url, definition.url) ||
      (original && !sameRepository(original.repository, selected.repository))
    )
      throw new ApplicationError(
        'scope',
        'この名前に登録されたリポジトリが変わりました。元の依頼の成果は記録に残っています',
      );
    if (kind === 'inspect' && !opened.place.project.inspections?.length)
      throw new ApplicationError(
        'scope',
        'この対象で使える点検がありません。検査は未実施です。運用設定と repositories.yaml の features を確認してください',
      );
    const allowed = continuedPaths(task, opened.place.project.allowed_paths);
    if (allowed?.length === 0)
      throw new ApplicationError(
        'scope',
        '指定された変更範囲が現在の対象と重なりません。元の提案と成果は記録に残ります',
      );
    if (allowed) opened.input.allowed_paths = allowed;
    const ready = await prepareTask(
      deps,
      settings,
      { ...opened, creator: created_by, continuation: task.id },
      signal,
    );
    if (ready.task.stage === 'choose')
      throw new ApplicationError(
        'invalid',
        `使える作業環境が複数あります。候補から選んでください（${ready.task.environment?.survey.candidates?.join('、') ?? ''}）`,
      );
    if (
      !ready.task.environment ||
      !ready.pinned.environment ||
      ready.task.input.target !== target ||
      (kind === 'inspect' && !ready.task.inspecting)
    )
      throw new ApplicationError('scope', 'この対象で作業を始めるための環境が決まりませんでした');
    const conditions = describe(ready, kind, settings, selected.repository);
    const proof = digest({
      conditions,
      pin: ready.task.pin_digest,
      source: ready.task.source_digest,
      context: ready.task.context_digest,
    });
    // Refreshing an older consultation may retire a rule even if its source has since been deleted.
    const hadCommandRules = Object.values(prior.context).some((stage) =>
      stage?.denials?.some((rule) => rule.provider === 'codex' && 'command' in rule),
    );
    const notices = layerNotices(ready.pinned.context_record, ready.pinned.versions, hadCommandRules);
    const differences = changes(task, prior, ready, conditions);
    if (hadCommandRules && !differences.includes('context')) differences.push('context');
    if (
      task.development &&
      task.development.proof !== proof &&
      (!differences.length || changedSettings(prior, ready.pinned, differences))
    )
      differences.push('settings');
    // A new commit outside the files read by this task requires confirmation but no extra model call.
    // For remotely fetched code there is no local tree to compare, so an advanced base needs a new reading.
    const reread =
      kind === 'plan' &&
      (hadCommandRules ||
        task.state === 'blocked' ||
        !task.input.target ||
        differences.includes('scope') ||
        task.context_digest !== ready.task.context_digest ||
        !same(prior.context_origins ?? [], ready.pinned.context_origins ?? []) ||
        task.source_digest !== ready.task.source_digest ||
        ((task.remote_source || ready.task.remote_source) && differences.includes('base')) ||
        (!!task.development && differences.includes('checks')));
    // Bind advice to this confirmation. A one-time migration message must not invalidate
    // the next approval once the old pin has been replaced. The proof covers the full new pin.
    const preview = digest({
      id: task.id,
      revision: task.revision,
      proof,
      kind,
      reread,
      brief: task.brief,
      notices,
    });
    const prepared: Confirmation = {
      ready,
      proof,
      preview: {
        kind: 'preview',
        revision: task.revision,
        preview,
        conditions: notices.length ? { ...conditions, notices } : conditions,
        ...(task.development && { previous: task.development.conditions }),
        changed: differences,
        reread,
      },
    };
    // Check the future assignment before asking the user to accept it, including a change of provider.
    await confirmPermission(
      { settings: async () => settings },
      continueTask(task, prepared),
      ready.pinned,
      signal,
    );
    return prepared;
  }

  return {
    async develop(id, value, by, signal) {
      const request = checkInput(() => developmentRequest(value));
      const stored = await deps.tasks.get(id);
      const { task } = stored;
      if (request.revision !== task.revision) throw new ApplicationError('conflict');
      if (!developmentKind(task)) throw new ApplicationError('action', unavailable);
      const settings = await callPort(() => deps.settings(signal), signal);
      const prepared = await prepare(task, request, settings, signal);
      const { preview, ready } = prepared;
      if (!request.preview) return preview;
      if (request.preview !== preview.preview) throw new ApplicationError('conflict', changed);
      if (task.development?.proof === prepared.proof)
        throw new ApplicationError('action', '作業条件に変更はありません。現在の提案を確認してください');
      const next = continueTask(task, prepared);
      const objects = await continuationObjects(deps, next, ready);
      const { implementation_stop: stop, notices = [] } = preview.conditions;
      const detail =
        preview.conditions.kind === 'inspect'
          ? '作業対象を確認し、登録済みの点検を依頼しました'
          : preview.reread
            ? '作業対象を確認しました。コードを読み直し、実装前に新しい提案を確認します'
            : stop
              ? '作業条件を確認しました'
              : '作業条件を確認しました。実装は提案の承認を待ちます';
      signal?.throwIfAborted();
      const saved = await deps.tasks.save(stored, next, {
        event: { kind: 'work_prepared', detail: [detail, stop, ...notices].filter(Boolean).join('。') },
        by,
        objects,
        binding: true,
      });
      return { kind: 'prepared', task: saved.task };
    },
    async confirmDevelopment(task, settings, signal) {
      if (!task.development) return;
      const current = await prepare(task, { revision: task.revision }, settings, signal);
      if (current.proof !== task.development.proof) throw new ApplicationError('scope', changed);
      const stop = current.preview.conditions.implementation_stop;
      if (stop) throw new ApplicationError('scope', stop);
    },
  };
}

function describe(
  { task, pinned }: Prepared,
  kind: DevelopmentKind,
  settings: Settings,
  repository: string,
): DevelopmentConditions {
  const { project } = pinned;
  const { environment, definition, input } = task;
  if (!environment || !definition || !input.target) throw new ApplicationError('snapshot');
  const checks =
    kind === 'inspect'
      ? (project.inspections ?? []).map((item) => item.title)
      : project.checks.map((command, index) => recordedCommand(project, index, command).join(' '));
  return compact({
    kind,
    target: input.target,
    repository,
    branch: project.branch,
    base: task.base,
    context_commit: definition.commit,
    source_paths: task.source_paths,
    allowed_paths: input.allowed_paths,
    backend: input.backend,
    environment: environment.name,
    image: environment.image,
    checks,
    implementation_stop: kind === 'plan' ? implementationNotice(pinned, 'recheck') : undefined,
    conditional: kind === 'inspect' ? 0 : (pinned.environment?.checks_on_change?.length ?? 0),
    comparison: kind === 'plan' && !!project.comparison,
    draft: task.pr_first ? task.github : undefined,
    recipients: kind === 'inspect' ? [] : recipientsOf(settings.config),
  });
}

/** Report simultaneous operational changes even when the code or policy changed too. */
function changedSettings(before: Pinned, after: Pinned, changed: ChangedCondition[]): boolean {
  const operational = (pin: Pinned) => ({
    timeout: pin.timeout,
    backend: { ...pin.backend, image: undefined },
    environment: { ...pin.environment, image: undefined, checks: undefined, checks_on_change: undefined },
    // A provider switch is already shown by name. Same-name credential or model changes remain private.
    ...(changed.includes('recipients') ? {} : { roles: pin.roles, alternates: pin.alternates }),
  });
  return !same(operational(before), operational(after));
}

/** Show only affected categories. Never send a private value in order to explain a change. */
function changes(
  before: Task,
  prior: Pinned,
  { task: next, pinned }: Prepared,
  now: DevelopmentConditions,
): ChangedCondition[] {
  const list: ChangedCondition[] = [];
  const past = before.development?.conditions;
  if (!before.input.target) list.push('target');
  else if (
    before.base !== next.base ||
    before.source_digest !== next.source_digest ||
    before.branch !== next.branch ||
    prior.project.path !== pinned.project.path ||
    prior.project.source !== pinned.project.source
  )
    list.push('base');
  if (
    before.definition?.digest !== next.definition?.digest ||
    before.definition?.commit !== next.definition?.commit ||
    before.context_digest !== next.context_digest
  )
    list.push('context');
  if (
    !same(before.source_paths ?? [], now.source_paths ?? []) ||
    !same(before.input.allowed_paths ?? [], now.allowed_paths ?? [])
  )
    list.push('scope');
  if (past?.backend !== now.backend || past.environment !== now.environment || past.image !== now.image)
    list.push('environment');
  if (
    !past ||
    !same(prior.project.checks, pinned.project.checks) ||
    !same(prior.project.comparison ?? null, pinned.project.comparison ?? null) ||
    !same(prior.environment?.checks_on_change ?? [], pinned.environment?.checks_on_change ?? []) ||
    !same(past.checks, now.checks)
  )
    list.push('checks');
  if (past?.draft !== now.draft) list.push('publication');
  if (past && !same(past.recipients, now.recipients)) list.push('recipients');
  return list;
}

/** Keep the original request, answers, usage, attempt records, actor and outputs. Replace only the working conditions. */
function continueTask(before: Task, { ready: { task: accepted }, proof, preview }: Confirmation): Task {
  if (!before.definition || !before.pin_digest) throw new ApplicationError('snapshot');
  const origins: AnswerOrigin[] = [...(before.development?.origins ?? [])];
  const covered = new Set(origins.flatMap((item) => item.refs));
  const refs = (before.outputs ?? []).map((output) => output.ref).filter((ref) => !covered.has(ref));
  if (refs.length)
    origins.push(
      compact({
        refs,
        base: before.base,
        definition: before.definition,
        target: before.input.target,
        pin_digest: before.pin_digest,
        pin_revision: before.pin_revision,
      }),
    );
  const next = structuredClone(before);
  updateConditions(next, accepted);
  next.development = {
    revision: before.revision + 1,
    conditions: preview.conditions,
    base_revision:
      before.source_digest === accepted.source_digest
        ? (before.development?.base_revision ?? 0)
        : before.revision + 1,
    proof,
    changed: preview.changed,
    origins,
  };
  next.state = 'queued';
  next.retries = 0;
  delete next.problem;
  delete next.after;
  delete next.internal_mode;
  delete next.manifest_digest;
  delete next.originals;
  delete next.base_image;
  if (preview.conditions.kind === 'inspect') {
    next.inspecting = true;
    next.stage = 'verify';
    next.route_reason = accepted.route_reason;
  } else {
    next.preference = 'plan';
    next.stage = 'respond';
    if (preview.reread) delete next.proposal_evidence;
    else next.state = 'proposal';
  }
  return compact(next);
}

function updateConditions(next: Task, fresh: NewTask): void {
  const { target, backend, environment, context, allowed_paths } = fresh.input;
  next.input = compact({ ...next.input, target, backend, environment, context, allowed_paths });
  const {
    definition,
    base,
    excluded,
    source_paths,
    source_digest,
    settings_revision,
    context_digest,
    context_versions,
    remote_source,
    github,
    pr_first,
    branch,
    demo,
    notes_only,
    agent_names,
    max_reworks,
    carry_corrections,
  } = fresh;
  Object.assign(next, {
    definition,
    base,
    excluded,
    source_paths,
    source_digest,
    settings_revision,
    context_digest,
    context_versions,
    remote_source,
    github,
    pr_first,
    branch,
    demo,
    notes_only,
    agent_names,
    max_reworks,
    carry_corrections,
    environment: fresh.environment,
  });
}

/** The store is append-only. Packs already stored by content are verified, never overwritten. */
async function continuationObjects(
  { store, tasks }: Ports,
  next: Task,
  { change, pinned }: Prepared,
): Promise<StoredObject[]> {
  const objects = [replacePin(next, pinned)];
  for (const item of change.objects ?? []) {
    if (item.name === 'pin') continue;
    if (
      item.name === 'base' &&
      next.development &&
      next.development.base_revision !== next.development.revision
    ) {
      await tasks.confirm(next, 'base', next.source_digest);
      continue;
    }
    if (item.name.startsWith('pack/')) {
      try {
        const saved = await store.object(next.id, item.name);
        if (sha256(saved) !== sha256(item.data)) throw new ApplicationError('snapshot');
        continue;
      } catch (error) {
        if (!isStoreError(error, 'not_found')) throw error;
      }
    }
    objects.push(item);
  }
  return objects;
}
