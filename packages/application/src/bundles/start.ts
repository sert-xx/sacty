import type { BundleOperations, BundleRequest, TargetWork } from '@sacty/contracts/bundles';
import { digest, newId } from '@sacty/contracts/digest';
import { githubSite } from '@sacty/contracts/github';
import type { NewRecord } from '@sacty/contracts/store';
import type { Creator, NewInput, Task } from '@sacty/contracts/task';
import { parseBundle, selectedTests, coverage } from '@sacty/domain/bundles/plan';
import { lookup } from '@sacty/domain/policy/shape';
import { validateNewInput } from '@sacty/domain/input';
import { book } from '../automation/registry.js';
import { importTicket, type GroupImport } from '../automation/tickets.js';
import { ApplicationError, checkInput } from '../errors.js';
import { checkKey, createIntake } from '../intake.js';
import { openRequest } from '../intake/open.js';
import { prepareTask } from '../intake/prepare.js';
import { identified } from '../person.js';
import { isRegistered } from '../projects.js';
import type { Dependencies } from '../service.js';
import { manualKey, type NewTask, type Change } from '../tasks.js';

export function createBundles(deps: Dependencies): BundleOperations['startBundle'] {
  return async (value, key, creator, signal) => {
    const request = checkInput(() => parseBundle(value));
    const by = identified(creator);
    checkKey(key);
    const first = request.targets.find((t) => t.role === 'change');
    if (!first) throw new ApplicationError('invalid');
    if (request.ticket) {
      const [id] = request.ticket.split(':');
      const pending = id && (await book(deps).read('choice', id));
      if (!pending || pending.body.input.project !== request.project) throw new ApplicationError('conflict');
      if (request.targets.some((t) => t.role === 'change' && !pending.body.targets.includes(t.target)))
        throw new ApplicationError('scope', 'チケットで選択できる変更対象を確認してください');
      const result = await importTicket(
        deps,
        { ...pending.body.input, receipt: request.ticket, target: first.target },
        by,
        signal,
        undefined,
        request.targets.length === 1
          ? undefined
          : (source) => start(deps, request, source.creator, source.key, signal, source),
        { environment: first.environment, preview: request.preview },
      );
      if (!('task' in result)) throw new ApplicationError('conflict');
      const signature = ({ target, role, environment, after }: TargetWork) => [
        target,
        role,
        environment ?? '',
        after ?? [],
      ];
      const expected = request.targets.map(signature);
      const actual = result.task.bundle?.members.map(signature) ?? [
        [result.task.input.target, 'change', first.environment ? result.task.input.environment : '', []],
      ];
      if (digest(expected) !== digest(actual))
        throw new ApplicationError('conflict', 'この課題は別の対象で受付済みです');
      return result.task;
    }
    if (request.targets.length === 1) return createIntake(deps).create(input(request, first), key, by, signal);
    return start(deps, request, by, manualKey(by, key), signal);
  };
}

function input(
  { title, request, project, backend, preview }: BundleRequest,
  { role, target, environment }: TargetWork,
): NewInput {
  return {
    title,
    request,
    project,
    backend,
    preview,
    target,
    environment,
    mode: role === 'reference' ? 'research' : 'plan',
  };
}

function record(task: NewTask, change: Change, key: string, input_hash: string): NewRecord {
  const body: Task = { ...task, revision: 0, updated: 0, created: 0 };
  return {
    draft: { body, id: task.id, revision: 0, state: task.state, key, input_hash },
    event: change.event,
    objects: change.objects,
  };
}

async function start(
  deps: Dependencies,
  request: BundleRequest,
  by: Creator,
  key: string,
  signal?: AbortSignal,
  external?: Parameters<GroupImport>[0],
) {
  const { store, tasks } = deps;
  const hash = digest(external ? { key, targets: request.targets } : { bundle: request });
  const existing = await tasks.find(key);
  if (existing) {
    if (existing.input_hash !== hash) throw new ApplicationError('conflict');
    return existing.task;
  }
  if (!store.createFamily) throw new ApplicationError('settings', '一括登録に対応した保存先が必要です');
  const settings = await deps.settings(signal);
  if (!isRegistered(settings.config, request.project))
    throw new ApplicationError('scope', '同じ Git 登録プロジェクトの対象を選択してください');
  const prepared = [];
  const parent = newId();
  for (const item of request.targets) {
    const member = input(request, item);
    if (external) {
      member.title = external.text.title;
      member.request = external.text.request;
      if (item.role === 'change') member.criteria = external.text.criteria;
      member.backend = external.backend;
    }
    const opened = await openRequest(
      deps,
      settings.config,
      checkInput(() => validateNewInput(member)),
      signal,
    );
    const { task, change, pinned } = await prepareTask(deps, settings, { ...opened, creator: by }, signal);
    if (
      (task.remote_source && !task.github) ||
      !task.definition ||
      !pinned.definition ||
      task.input.target !== item.target
    )
      throw new ApplicationError('scope', '対象の Git 登録を確認してください');
    prepared.push({ task, change, item, definition: pinned.definition.definition });
  }
  const anchor = prepared.find((p) => p.item.role === 'change');
  if (!anchor) throw new ApplicationError('invalid');
  const hosts = new Set<string>();
  const changing = new Set<string>();
  for (const { task, item, definition } of prepared) {
    const targetDef = lookup(definition.targets, item.target);
    if (
      !targetDef ||
      digest(task.definition) !== digest(anchor.task.definition) ||
      task.context_digest !== anchor.task.context_digest ||
      task.input.backend !== anchor.task.input.backend ||
      task.remote_source !== anchor.task.remote_source
    )
      throw new ApplicationError(
        'conflict',
        '登録版、規約、取得方式、実行先をそろえてから再度依頼してください',
      );
    if (task.remote_source && task.github) hosts.add(githubSite(task.github).host);
    if (item.role === 'change') {
      const target = task.github?.toLowerCase() ?? targetDef.repository;
      if (changing.has(target))
        throw new ApplicationError('scope', '同じリポジトリの変更を一つの対象にまとめてください');
      changing.add(target);
    }
  }
  if (hosts.size > 1)
    throw new ApplicationError('scope', '一つの組み合わせ検証に複数の GitHub ホストは使えません');
  const affected = anchor.definition.combination_faults?.find(
    (f) => !f.targets || f.targets.every((name) => request.targets.some((t) => t.target === name)),
  );
  if (affected) throw new ApplicationError('scope', affected.message);
  const combinations = selectedTests(request.targets, anchor.definition.combinations);
  const problem = coverage(request.targets, combinations);
  if (problem) throw new ApplicationError('scope', problem);
  // Reuse the same fixed base and guidance. The coordinator runs only a planner against the first writable target.
  const root: NewTask = {
    ...anchor.task,
    id: parent,
    state: 'coordinating',
    bundle: {
      members: prepared.map(({ task, item }) => ({ ...item, id: task.id, base: task.base })),
      combinations,
      results: [],
    },
  };
  delete root.pr_first;
  if (external) root.origin = external.origin;
  const children = prepared.map(({ task, change, item }) => {
    task.member = {
      parent,
      role: item.role,
      ...(external?.origin.ticket && { ticket_key: external.origin.ticket.key }),
    };
    if (item.role === 'reference') delete task.pr_first;
    return record(task, change, 'member/' + parent + '/' + task.id, digest([parent, item, task.base]));
  });
  const change = {
    ...anchor.change,
    event: { kind: 'bundle_created', detail: '対象と版を固定しました。各対象の調査を始めます' },
  };
  signal?.throwIfAborted();
  const stored = await store.createFamily(record(root, change, key, hash), children);
  return (await tasks.get(stored.id)).task;
}
