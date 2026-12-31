import type { Config } from '@sacty/contracts/config';
import type {
  ContextEdit,
  ContextMaterial,
  Creator,
  KnowledgePR,
  KnowledgePreview,
  KnowledgeRequest,
  ProjectPreview,
  ProjectStop,
  Task,
} from '@sacty/contracts/task';
import { validateContextEdit, validateKnowledgeRequest } from '@sacty/domain/input';
import { compact } from '@sacty/domain/input/fields';
import { lookup } from '@sacty/domain/policy/shape';
import { resolveEnvironment } from '@sacty/domain/project';

import { describeFit } from './cli-fit.js';
import { ApplicationError, callPort, checkInput } from './errors.js';
import { evidence } from './evidence.js';
import { fixedContext } from './fixed-context.js';
import { prepareDraft, type Draft } from './guidance/draft.js';
import { packBackends } from './pack.js';
import { identified } from './person.js';
import type { Settings } from './ports.js';
import { isRegistered, previewProject } from './projects.js';
import type { Dependencies, Guidance } from './service.js';
import type { StoredTask } from './tasks.js';

const messages = {
  context: '登録済みの規約を選んでください',
  project: 'このプロジェクトで使用できる規約を選んでください',
  registered:
    'このプロジェクトの規約は、登録した Git で決まります。規約の名前には、プロジェクトの登録名を指定してください',
  layer: 'この依頼で使用した規約から、GitHub にある層を選んでください',
  unconnected:
    'AI の接続先がないため、使えるのは確認までです。依頼するには、運用者が運用設定の providers に claude か codex の認証を指定し、再起動してください',
  unpacked:
    '使うスキルに補助ファイルがあり、渡せる実行先がないため、相談も含めて依頼できません。運用者が実行先に workspace: task を指定し、再起動してください',
} as const;

/**
 * Shows the guidance and proposes additions to it. Git stays authoritative: a
 * proposal is a draft pull request, and only later tasks read what was merged.
 */
export function createGuidance(
  deps: Pick<Dependencies, 'tasks' | 'settings' | 'contexts' | 'compareDecisions' | 'projects'>,
): Guidance {
  const { tasks, settings, contexts, compareDecisions, projects } = deps;

  const current = (signal?: AbortSignal): Promise<Settings> => callPort(() => settings(signal), signal);

  async function look(config: Config, project: string, signal?: AbortSignal): Promise<ProjectPreview> {
    if (projects === undefined) throw new ApplicationError('settings');
    const { preview, warnings } = await previewProject({ projects }, config, project, signal);
    const { pack_backends, stops = [], warnings: notes = [] } = assess(config, preview);
    const all = [...warnings, ...notes];
    return compact<ProjectPreview>({
      ...preview,
      pack_backends,
      stops: stops.length === 0 ? undefined : stops,
      warnings: all.length === 0 ? undefined : all,
    });
  }

  const projectContext: Guidance['projectContext'] = async (project, context, signal) => {
    const { config } = await current(signal);
    if (project !== '' && isRegistered(config, project)) {
      if (context !== project) throw new ApplicationError('scope', messages.registered);
      return requireContext(await look(config, project, signal));
    }
    checkContext(config, context);
    if (project !== '') {
      const registered = lookup(config.projects, project);
      const permitted = registered?.contexts ?? [];
      if (registered === undefined || (permitted.length > 0 && !permitted.includes(context))) {
        throw new ApplicationError('scope', messages.project);
      }
    }
    const selection = project === '' ? {} : { project };
    const loaded = await callPort(() => contexts.load(config, [context], selection, signal), signal);
    const { digest, stages, versions = [] } = loaded[context];
    return { digest, stages, versions };
  };

  /** Rejects if the person would no longer see what they confirmed. */
  async function confirmUnchanged(
    id: string,
    request: KnowledgeRequest,
    draft: Draft,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { task } = await tasks.get(id);
    if (task.revision !== request.revision) throw new ApplicationError('conflict');
    const fresh = await prepareDraft(deps, task, request, signal);
    if (fresh.evidence !== draft.evidence || fresh.settings.revision !== draft.settings.revision) {
      throw new ApplicationError('conflict');
    }
  }

  async function keepReceipt(stored: StoredTask, receipt: KnowledgePR, by: Creator): Promise<void> {
    const { url, preview = '' } = receipt;
    const next = structuredClone(stored.task);
    next.knowledge_prs = [...(next.knowledge_prs ?? []), receipt];
    const event = { kind: 'knowledge_pr', detail: `開発知識のドラフト PR を作成しました。${url}` };
    try {
      await tasks.save(stored, next, { event, by, objects: [evidence(`knowledge/${preview}`, receipt)] });
    } catch (cause) {
      // The store can lose its reply after it has saved the receipt.
      const saved = await tasks.get(next.id).catch(() => undefined);
      if (saved !== undefined && findReceipt(saved.task, receipt) !== undefined) return;
      const message = `ドラフト PR ${url} を作成しました。依頼の履歴には保存できませんでした`;
      throw new ApplicationError('external', message, { cause });
    }
  }

  return {
    current,
    projectContext,

    async previewProject(project, signal) {
      const { config } = await current(signal);
      return look(config, project, signal);
    },

    async snapshotContext(id) {
      const { task } = await tasks.get(id);
      return (await fixedContext(tasks, task)).material;
    },

    async decisionChanges(id, signal) {
      const { task } = await tasks.get(id);
      const { project, context } = task.input;
      const { material: before } = await fixedContext(tasks, task);
      const { stages, versions } = await projectContext(project, context, signal);
      return { ...compareDecisions(before.stages, stages, project), versions };
    },

    /**
     * The branch of a proposal is derived from its content. If the outcome of a
     * write is unknown, the same request therefore finds it instead of
     * proposing it twice, and no intent has to be stored first.
     */
    async proposeKnowledge(id, input, by, signal) {
      const request = checkInput(() => validateKnowledgeRequest(input));
      const stored = await tasks.get(id);
      const { task } = stored;
      if (task.revision !== request.revision) {
        // The person can have missed the reply to exactly this request.
        const receipt = findReceipt(task, request);
        if (receipt === undefined) throw new ApplicationError('conflict');
        return replay(receipt);
      }

      const draft = await prepareDraft(deps, task, request, signal);
      const { origin, file, text } = draft;
      const { context_versions: versions = [], input: accepted } = task;
      const layer = versions.find(({ name }) => name === request.layer);
      const repository = layer?.github;
      if (layer === undefined || !repository) throw new ApplicationError('scope', messages.layer);

      const { commit: originCommit, ref: branch } = layer;
      const { preview } = request;
      // Before the write, because a proposal in Git cannot be taken back for want of a person.
      const person = identified(by);
      const decision = request.ref !== undefined;
      const edit: ContextEdit = {
        profile: accepted.context,
        layer: layer.name,
        commit: originCommit,
        file,
        text,
        preview,
      };
      const proposal = {
        project: accepted.project,
        decision,
        evidence: draft.evidence,
        versions,
        permit: () => confirmUnchanged(id, request, draft, signal),
      };
      const change = await callPort(() => contexts.propose(draft.settings, edit, proposal, signal), signal);
      const result: KnowledgePreview = { ...origin, repository, branch, ...change };
      if (decision) result.origin_commit = originCommit;
      if (preview === undefined) return result;

      const { base, commit, url } = change;
      if (commit === undefined || url === undefined) throw new ApplicationError('external');
      // The proposal exists now, so its receipt is stored even if the caller has gone.
      await keepReceipt(stored, { ...request, edition: origin.edition, base, commit, url }, person);
      return result;
    },

    async contextFiles(context, signal) {
      const { config } = await current(signal);
      checkContext(config, context);
      return callPort(() => contexts.files(config, context, signal), signal);
    },

    async editContext(input, signal) {
      const edit = checkInput(() => validateContextEdit(input));
      const inForce = await current(signal);
      return callPort(() => contexts.edit(inForce, edit, signal), signal);
    },
  };
}

function checkContext({ contexts = {} }: Settings['config'], name: string): void {
  if (!Object.hasOwn(contexts, name)) throw new ApplicationError('scope', messages.context);
}

/**
 * What the settings of the operator mean for requests now. Looking at the project
 * needs none of it, and neither the guidance nor its record depends on it.
 */
function assess(
  config: Config,
  { context, definition }: ProjectPreview,
): Pick<ProjectPreview, 'pack_backends' | 'stops' | 'warnings'> {
  const stops: ProjectStop[] = [];
  if (Object.keys(config.providers).length === 0) stops.push({ message: messages.unconnected });
  const { base_environment: base } = definition;
  const { problem } = resolveEnvironment(config, base, config.defaults.backend);
  if (problem !== undefined) {
    const message = `コードを変えない依頼に使う作業環境 ${base} を、既定の実行先で使えません。別の実行先を選ぶか、運用者に登録を確認してください`;
    stops.push({ message, reasons: [problem] });
  }
  if (context === undefined) return { stops };

  const able = packBackends(config, context.stages);
  if (able?.length === 0) stops.push({ message: messages.unpacked });
  const fit = describeFit(config, context.stages);
  return {
    pack_backends: able?.length === 0 ? undefined : able,
    stops: [...stops, ...fit.stops],
    warnings: fit.notes,
  };
}

/** The person asked for the guidance alone, so its fault is the answer. */
function requireContext({ context, context_fault: fault }: ProjectPreview): ContextMaterial {
  if (context !== undefined) return context;
  throw new ApplicationError(fault?.code === 'unreachable' ? 'external' : 'scope', fault?.message);
}

const requestFields = ['revision', 'layer', 'name', 'ref', 'when', 'rule', 'preview'] as const;

/** A receipt always has a preview, so a request without one never finds any. */
function findReceipt({ knowledge_prs = [] }: Task, request: KnowledgeRequest): KnowledgePR | undefined {
  return knowledge_prs.find((receipt) => requestFields.every((field) => receipt[field] === request[field]));
}

/**
 * Repeats only what is known from the receipt. It neither states that the pull
 * request is still open nor permits another write.
 */
function replay({ edition, preview = '', base, commit, url }: KnowledgePR): KnowledgePreview {
  return {
    edition,
    preview,
    base,
    commit,
    url,
    path: '',
    diff: '',
    policy: '',
    digest: '',
    source: '',
    ref: '',
    repository: '',
    branch: '',
    assignment: '',
    evidence: [],
  };
}
