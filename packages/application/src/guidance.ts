import type { ContextEdit, KnowledgePR, KnowledgePreview, KnowledgeRequest, Task } from '@sacty/contracts/task';
import { validateContextEdit, validateKnowledgeRequest } from '@sacty/domain/input';
import { lookup } from '@sacty/domain/policy/shape';

import { ApplicationError, callPort, checkInput } from './errors.js';
import { evidence } from './evidence.js';
import { fixedContext } from './fixed-context.js';
import { prepareDraft, type Draft } from './guidance/draft.js';
import type { Settings } from './ports.js';
import type { Dependencies, Guidance } from './service.js';
import type { StoredTask } from './tasks.js';

const messages = {
  context: '登録済みの規約を選んでください',
  project: 'このプロジェクトで使用できる規約を選んでください',
  layer: 'この依頼で使用した規約から、GitHub にある層を選んでください',
} as const;

/**
 * Shows the guidance and proposes additions to it. Git stays authoritative: a
 * proposal is a draft pull request, and only later tasks read what was merged.
 */
export function createGuidance(
  deps: Pick<Dependencies, 'tasks' | 'settings' | 'contexts' | 'compareDecisions'>,
): Guidance {
  const { tasks, settings, contexts, compareDecisions } = deps;

  const current = (signal?: AbortSignal): Promise<Settings> => callPort(() => settings(signal), signal);

  const projectContext: Guidance['projectContext'] = async (project, context, signal) => {
    const { config } = await current(signal);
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

  async function keepReceipt(stored: StoredTask, receipt: KnowledgePR): Promise<void> {
    const { url, preview = '' } = receipt;
    const next = structuredClone(stored.task);
    next.knowledge_prs = [...(next.knowledge_prs ?? []), receipt];
    const event = { kind: 'knowledge_pr', detail: `開発知識のドラフト PR を作成しました。${url}` };
    try {
      await tasks.save(stored, next, { event, objects: [evidence(`knowledge/${preview}`, receipt)] });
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
    async proposeKnowledge(id, input, signal) {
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
      await keepReceipt(stored, { ...request, edition: origin.edition, base, commit, url });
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
