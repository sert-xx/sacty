import { posix } from 'node:path';

import type { KnowledgeProposal, Settings } from '@sacty/application/ports';
import {
  commitPattern,
  composeContext,
  contextFile,
  decisionProject,
  layerIncludes,
} from '@sacty/config/context';
import { layerBranch, profile } from '@sacty/config/load';
import type { Profile } from '@sacty/config/load';
import type { Bundle, ContextVersion, GitLayer } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { ContextChange, ContextEdit } from '@sacty/contracts/task';
import type { File } from '@sacty/contracts/worktree';
import { createFile, diffFor } from '@sacty/system/worktree';
import { lookup } from '@sacty/system/worktree/files';

import type { GitHubApi } from './api.js';
import { ContextGitError } from './error.js';
import { saveDirectly } from './github.js';
import { saveLocal } from './local.js';
import { findEarlier, propose } from './proposal.js';
import type { EarlierPull, Proposal } from './proposal.js';
import type { Destination } from './pulls.js';
import { ContextReader } from './reader.js';
import type { ContextSource } from './reader.js';
import type { SavedUpdate } from './repository.js';

/** One new text, which can be visible in several contexts. */
interface Change {
  edit: ContextEdit;
  layer: GitLayer;
  /** From the root of the repository, unlike the file of the edit. */
  path: string;
  /** The commit that the change applies to. */
  base: string;
  /** Only for a decision. */
  project: string | undefined;
  proposal: KnowledgeProposal | undefined;
}

/**
 * Checks a change against every context that would see it. Without the digest of
 * its preview nothing is written. With it everything is checked again, so that
 * exactly the displayed change is saved.
 */
export async function editContext(
  api: GitHubApi,
  { config, revision }: Settings,
  edit: ContextEdit,
  proposal?: KnowledgeProposal,
  signal?: AbortSignal,
): Promise<ContextChange> {
  checkRequest(edit, proposal);
  const edited = profile(config, edit.profile);
  const index = edited.git.findIndex(({ name }) => name === edit.layer);
  const layer = edited.git[index];
  if (index < 0 || !writable(layer, edit, proposal)) throw new ContextGitError('policy');

  const earlier = await findConfirmed(api, layer, edit, signal);
  const reader = new ContextReader(api);
  // A merge moves the branch, so a repeated confirmation is checked where it was made.
  if (earlier !== undefined) reader.pin(layer, layerBranch(layer), earlier.base);
  const options = { project: proposal?.project, editing: true, signal };
  const source = await reader.read(edited, options);
  const change: Change = {
    edit,
    layer,
    proposal,
    project: decisionProject(edit.file),
    path: layer.directory === undefined ? edit.file : `${layer.directory}/${edit.file}`,
    base: checkBase(source.versions, index, edit, proposal),
  };
  const before = lookup(source.documents[index].files, edit.file);
  if (before === edit.text) throw new Error('規約に変更がありません');

  const effects: Record<string, string> = {};
  const applies: string[] = [];
  let composed = '';
  for (const name of Object.keys(config.contexts ?? {})) {
    const candidate = profile(config, name);
    if (!candidate.git.some((item) => visibleFile(item, change) !== undefined)) continue;
    const read = name === edit.profile ? source : await reader.read(candidate, options);
    const stages = await composeChanged(name, candidate, read, change);
    effects[name] = digest([read.versions, stages]);
    if (name === edit.profile) composed = digest(stages);
    if (proposal === undefined) continue;
    const found = visibleStages(candidate, stages, change);
    if (name === edit.profile && found.length === 0) {
      throw new Error('別の層によって隠れる知識です。提案先を見直してください');
    }
    const owner = change.project === undefined ? [] : [change.project];
    applies.push(...found.map((stage) => [...owner, name, stage].join(' / ')));
  }
  applies.sort();

  const { patch } = await diffFor(
    before === undefined ? {} : { [edit.file]: textFile(before) },
    { [edit.file]: textFile(edit.text) },
    { signal },
  );
  const evidence = proposal === undefined ? null : [proposal.evidence, applies];
  const result: ContextChange = {
    preview: digest([
      revision,
      edit.profile,
      layer,
      change.path,
      edit.text,
      edit.issue ?? 0,
      effects,
      evidence,
    ]),
    base: change.base,
    path: change.path,
    diff: patch,
    policy: layer.write ?? '',
    digest: composed,
  };
  if (proposal !== undefined) result.applies = applies;
  if (!edit.preview) return result;
  if (edit.preview !== result.preview) throw new ContextGitError('conflict', { place: earlier?.url });
  return { ...result, ...(await save(api, change, result.preview, signal)) };
}

function textFile(text: string): File {
  return createFile(Buffer.from(text));
}

function checkRequest({ file, commit, issue = 0 }: ContextEdit, proposal: KnowledgeProposal | undefined): void {
  const validIssue = Number.isInteger(issue) && issue >= 0 && issue <= 0x7fff_ffff;
  if (!contextFile(file) || !commitPattern.test(commit) || !validIssue) throw new ContextGitError('policy');
  if (proposal === undefined) return;
  const { decision, evidence, project, versions } = proposal;
  // A task can only propose reference material, never an instruction or a rule.
  const allowed = decision ? decisionProject(file) === project : file.startsWith('knowledge/');
  if (!allowed || issue !== 0 || evidence === '' || versions.length === 0) throw new ContextGitError('policy');
}

/** A proposal and a change for an issue always need a review on GitHub. */
function writable(
  layer: GitLayer,
  { file, issue = 0 }: ContextEdit,
  proposal: KnowledgeProposal | undefined,
): boolean {
  const reviewed = layer.write === 'pull_request' && layer.github !== undefined && layer.path === undefined;
  const direct = layer.write === 'direct' && proposal === undefined && issue === 0;
  return (reviewed || direct) && layerBranch(layer) !== '' && layerIncludes(layer, file);
}

/** Returns the commit to change, if it is still the one that the person has seen. */
function checkBase(
  versions: readonly ContextVersion[],
  index: number,
  edit: ContextEdit,
  proposal: KnowledgeProposal | undefined,
): string {
  const current = versions[index];
  if (proposal?.decision) {
    // The branch can have moved since the task, for example by its own result.
    // The preview shows the latest text, but the destination must be the same.
    const fixed = proposal.versions[index];
    const moved = { ...fixed, commit: current.commit, digest: current.digest };
    if (fixed?.commit !== edit.commit || digest(moved) !== digest(current)) {
      throw new ContextGitError('conflict');
    }
    return current.commit;
  }
  const stale = proposal !== undefined && digest(versions) !== digest(proposal.versions);
  if (stale || current.commit !== edit.commit) throw new ContextGitError('conflict');
  return current.commit;
}

/** The name of the changed file within a layer. Several layers can share a directory. */
function visibleFile(layer: GitLayer, { layer: target, path }: Change): string | undefined {
  const same =
    layer.path === target.path &&
    layer.github?.toLowerCase() === target.github?.toLowerCase() &&
    layer.ref === target.ref;
  const prefix = layer.directory === undefined ? '' : `${layer.directory}/`;
  if (!same || !path.startsWith(prefix)) return undefined;
  const file = path.slice(prefix.length);
  return layerIncludes(layer, file) ? file : undefined;
}

async function composeChanged(
  name: string,
  candidate: Profile,
  { documents, decisions }: ContextSource,
  change: Change,
): Promise<Bundle> {
  const { git } = candidate;
  const { base, edit, project, proposal } = change;
  const changed = documents.map((document, index) => {
    const file = visibleFile(git[index], change);
    if (file === undefined) return document;
    if (document.version.commit !== base) throw new ContextGitError('conflict');
    // Below another directory, the same text could become an instruction.
    if (file !== edit.file && (proposal !== undefined || project !== undefined)) {
      throw new ContextGitError('policy');
    }
    return { ...document, files: { ...document.files, [file]: edit.text } };
  });
  try {
    const stages = await composeContext(candidate, changed, project);
    if (project === undefined) checkDecisionNames(git, decisions, stages);
    return stages;
  } catch (error) {
    const reason = error instanceof Error ? error.message : '合成できません';
    throw new Error(`規約 ${name}: ${reason}`, { cause: error });
  }
}

/**
 * Shared material must not take the name of any decision, or the project of that
 * decision could no longer accept a task. The project itself is not disclosed.
 */
function checkDecisionNames(layers: readonly GitLayer[], decisions: ReadonlySet<string>, stages: Bundle): void {
  const scope = layers.find((layer) => layer.decisions)?.stage;
  for (const [stage, material] of Object.entries(stages)) {
    if (scope !== undefined && scope !== stage) continue;
    const name = Object.keys(material?.knowledge ?? {}).find((key) => decisions.has(key));
    if (name !== undefined) {
      throw new Error(`共通資料 ${name} と同じ名前の決定があります。別の名前を使ってください`);
    }
  }
}

/** The stages that receive the new text, unless a later layer replaces it. */
function visibleStages({ git }: Profile, stages: Bundle, change: Change): string[] {
  const key = posix.basename(change.path, '.md');
  const layers = git.filter((layer) => visibleFile(layer, change) !== undefined).map(({ name }) => name);
  return Object.entries(stages)
    .filter(([, material]) => {
      const item = lookup(material?.knowledge ?? {}, key);
      return item?.text === change.edit.text.trim() && layers.includes(item.source.split('/')[0]);
    })
    .map(([stage]) => stage);
}

async function save(
  api: GitHubApi,
  change: Change,
  preview: string,
  signal: AbortSignal | undefined,
): Promise<SavedUpdate> {
  const { edit, layer, proposal, base, path } = change;
  const { text } = edit;
  const destination = destinationOf(layer, edit, preview);
  const { repository, target, title } = destination;
  const update = { ref: layer.ref, base, path, text, title };
  if (layer.path !== undefined) return { commit: await saveLocal(layer.path, update, signal) };
  if (layer.write === 'direct') return saveDirectly(api, repository, target, update, signal);
  const permit = proposal === undefined ? undefined : () => proposal.permit();
  const content = { base, files: [{ path, text }], body: describe(change), permit };
  const { commit, url, state } = await propose(api, { ...destination, ...content }, signal);
  return { commit, url, pull: state };
}

/** The pull request that an earlier attempt with the same confirmation has created. */
async function findConfirmed(
  api: GitHubApi,
  layer: GitLayer,
  edit: ContextEdit,
  signal: AbortSignal | undefined,
): Promise<EarlierPull | undefined> {
  if (!edit.preview || layer.write !== 'pull_request') return undefined;
  return findEarlier(api, destinationOf(layer, edit, edit.preview), signal);
}

function destinationOf(
  layer: GitLayer,
  { issue }: ContextEdit,
  preview: string,
): Destination & Pick<Proposal, 'title'> {
  const branch = issue
    ? `feat/issue-${issue}-context-${preview.slice(0, 12)}`
    : `sacty-v2/context-${preview.slice(0, 24)}`;
  const { name, github: repository = '' } = layer;
  return { repository, target: layerBranch(layer), branch, title: `docs: ${name} の規約を更新` };
}

/** The text of the pull request. It never refers to the task or its evidence. */
function describe({ edit, path, base, project, proposal }: Change): string {
  const parts = [
    `対象は \`${path}\`。基準版は \`${base}\`。この提案のマージ後に、新しい依頼で規約を再取得します。`,
  ];
  if (proposal !== undefined) {
    parts.unshift(
      project === undefined
        ? 'エージェントによる改善提案です。内容と適用範囲を確認してください。'
        : `プロジェクト \`${project}\` の判断を共有する提案です。適用する場面と例外を確認してください。元の依頼の訂正はこの提案に自動反映されません。`,
    );
  }
  if (edit.issue) parts.push(`Closes #${edit.issue}`);
  return parts.join('\n\n');
}
