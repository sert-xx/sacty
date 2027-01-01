import type {
  DefinitionReading,
  Definitions,
  PreparedChange,
  RegisteredSource,
} from '@sacty/application/ports';
import { definitionDigest, readDefinition } from '@sacty/config/definition';
import type { DefinitionContents } from '@sacty/config/definition';
import { configuredGithub } from '@sacty/contracts/github';
import { hostedApi } from './contextgit/api.js';
import { permitProposal } from '@sacty/config/permit';
import { definitionFiles } from '@sacty/contracts/project';
import type { DefinitionFile } from '@sacty/contracts/project-edit';

import { systemApi } from './contextgit.js';
import type { GitHubApi } from './contextgit.js';
import { ContextGitError } from './contextgit/error.js';
import { propose } from './contextgit/proposal.js';
import {
  applyEdit,
  bodyOf,
  changedFiles,
  diffOf,
  findUnreadable,
  textsOf,
  titleOf,
} from './definitions/change.js';
import { branchOf, findProposal, listProposals, stateOf } from './definitions/proposals.js';
import { judge, readCurrent, readEarlier, readHistory } from './definitions/version.js';
import type { CurrentVersion, VersionHistory } from './definitions/version.js';
import { policyOf, withRegistered } from './projects/open.js';
import type { ProjectOptions } from './projects/open.js';

const messages = {
  unlisted:
    '設定変更の PR を確認できないため、今はここから PR を作れません。運用者が、制御側の gh のログイン、GitHub への接続、登録した Git への権限を確認してください。作成済みの PR は GitHub で確認できます',
  unconfirmed:
    '設定変更の PR を確認できません。運用者が、制御側の gh のログイン、GitHub への接続、登録した Git への権限を確認してから、同じ内容でもう一度送ってください',
} as const;

type ReadVersion = CurrentVersion & VersionHistory;
type JudgedVersion = CurrentVersion & {
  after: DefinitionContents;
  judged: Pick<PreparedChange, 'impacts' | 'refusal'>;
};

/**
 * The definitions in the registered repositories. Git is read like for a request,
 * with what the operator permits for it. GitHub is only asked about pull requests.
 */
export function createDefinitions(options: ProjectOptions, connection: GitHubApi = systemApi): Definitions {
  const api = hostedApi(connection);
  /** Outside of `read` and `prepare`, there is no one to explain a fault to but the caller. */
  async function latest(source: RegisteredSource, signal?: AbortSignal): Promise<CurrentVersion> {
    const current = await withRegistered(options, source, signal, readCurrent);
    if (current.fault !== undefined) throw new Error(current.fault.message);
    return current;
  }

  /** Without a permission, the login of the operator is not used at all. */
  async function findProposals(
    source: RegisteredSource,
    { branch, line, version }: ReadVersion,
    signal?: AbortSignal,
  ): Promise<Pick<DefinitionReading, 'permission' | 'proposals'>> {
    const permission = permitProposal(policyOf(source, options.shared));
    if (permission.fault !== undefined) return { permission, proposals: [] };
    const place = { repository: permission.github, target: branch };
    try {
      const inForce = { current: version.digest, line };
      return { permission, proposals: await listProposals(api, place, inForce, signal) };
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof ContextGitError)) throw error;
      // The definition is known all the same. An empty list alone would say that there are none.
      return { permission: { fault: { code: 'unreachable', message: messages.unlisted } }, proposals: [] };
    }
  }

  return {
    async read(source, signal) {
      const found = await withRegistered<ReadVersion>(options, source, signal, async (project) => ({
        ...(await readCurrent(project)),
        ...(await readHistory(project)),
      }));
      if (found.fault !== undefined) return found;
      const { branch, contents, history, version } = found;
      const { fault } = readDefinition(source.name, contents);
      return {
        ...version,
        branch,
        files: textsOf(contents),
        ...(fault !== undefined && { definition_fault: fault }),
        history,
        ...(await findProposals(source, found, signal)),
      };
    },

    async prepare(source, edit, signal) {
      const found = await withRegistered<JudgedVersion>(options, source, signal, async (project) => {
        const current = await readCurrent(project);
        const { contents: before } = current;
        const restored = edit.restore === undefined ? undefined : await readEarlier(project, edit.restore);
        if (restored !== undefined && 'fault' in restored) return restored;
        const after = applyEdit(edit, before, restored);
        const fault = findUnreadable(edit, before, after);
        if (fault !== undefined) return { fault };
        return { ...current, after, judged: await judge(project, before, after) };
      });
      if (found.fault !== undefined) return found;
      const { after, branch, contents: before, judged, version } = found;
      return {
        base: version,
        branch,
        before: textsOf(before),
        after: textsOf(after),
        digest: definitionDigest(after),
        diff: await diffOf(before, after, signal),
        title: titleOf(edit),
        body: bodyOf(edit, changedFiles(before, after), version.commit),
        ...judged,
        permission: permitProposal(policyOf(source, options.shared)),
      };
    },

    async find(source, edit, reference, signal) {
      const repository = configuredGithub(source.url, policyOf(source, options.shared).access?.github_hosts);
      // No other host can have received a proposal.
      if (repository === undefined) return undefined;
      const { branch: target, version } = await latest(source, signal);
      const wanted = { current: version.digest, edit, reference };
      return explained(() => findProposal(api, { repository, target }, wanted, signal));
    },

    async propose(source, change, reference, permit, signal) {
      const destination = (): string => {
        const { fault, github } = permitProposal(policyOf(source, options.shared));
        if (fault !== undefined) throw new Error(fault.message);
        return github;
      };
      const { after, base, before, body, branch: target, digest, title } = change;
      const changed = (Object.keys(definitionFiles) as DefinitionFile[]).filter(
        (file) => before[file] !== after[file],
      );
      const proposal = {
        repository: destination(),
        target,
        branch: branchOf(reference),
        base: base.commit,
        files: changed.map((file) => ({ path: definitionFiles[file], text: after[file] ?? null })),
        title,
        body,
        onlyDefault: true,
        permit: async () => {
          await permit();
          destination();
        },
      };
      const { state, url } = await explained(() => propose(api, proposal, signal));
      // Somebody can have merged it since it was looked for. Then only Git knows what is in force.
      const current = state === 'merged' ? (await latest(source, signal)).version.digest : base.digest;
      const versions = { base: base.digest, current, proposed: digest };
      return { url, state: stateOf(state, versions), digest, reference };
    },
  };
}

/** The shared steps speak of the guidance, which is not what the person has changed here. */
async function explained<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (!(error instanceof ContextGitError) || error.code !== 'read') throw error;
    throw new Error(messages.unconfirmed, { cause: error });
  }
}
