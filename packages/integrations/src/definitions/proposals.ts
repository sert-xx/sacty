import type { EarlierProposal, FoundProposal } from '@sacty/application/ports';
import { definitionDigest } from '@sacty/config/definition';
import type { DefinitionContents } from '@sacty/config/definition';
import { definitionFiles } from '@sacty/contracts/project';
import type { ProjectEdit, ProposalState } from '@sacty/contracts/project-edit';
import type { PullState } from '@sacty/contracts/task';

import type { GitHubApi } from '../contextgit/api.js';
import { expecting } from '../contextgit/error.js';
import { readBlob, readCommit, readTree } from '../contextgit/github.js';
import { findPull, listPulls } from '../contextgit/pulls.js';
import type { Destination, ProposedPull } from '../contextgit/pulls.js';
import type { TreeEntry } from '../contextgit/repository.js';
import { once } from '../gitsource/source.js';
import { applyEdit, titleOf, titleStart } from './change.js';

// The pull requests with a definition. They are read through GitHub and not
// written here. Only their content tells what they are, never their name. One that
// others have altered is not left out, but it is marked, or nobody could follow it.

const prefix = 'sacty-v2/settings-';
const referencePattern = /^[0-9a-f]{24}$/;
/** Each one needs several requests. */
const maxListed = 10;
/** How far below the latest commit of an altered branch the proposal and its base are looked for. */
const maxBelow = 6;
/** The limit of a definition file. */
const maxFile = 512 * 1024;
const names: readonly string[] = Object.values(definitionFiles);

type Place = Omit<Destination, 'branch'>;

/** One commit, as far as it can belong to a proposal. */
interface Version {
  files: DefinitionContents;
  /** Everything else in the repository. */
  rest: string;
  parents: readonly string[];
  title: string;
}

interface DefinitionChange {
  before: DefinitionContents;
  after: DefinitionContents;
  title: string;
}

export function branchOf(reference: string): string {
  if (!referencePattern.test(reference)) throw new TypeError('The reference of a proposal has another form');
  return prefix + reference;
}

/** GitHub only knows whether something was merged. Whether it is in force depends on the definition as it is now. */
export function stateOf(
  pull: PullState,
  { base, current, proposed }: Readonly<Record<'base' | 'current' | 'proposed', string>>,
): ProposalState {
  if (pull === 'closed') return 'closed';
  if (pull === 'merged') return current === proposed ? 'applied' : 'differs';
  return current === base ? 'open' : 'outdated';
}

/** The proposals to show, given the digest of the definition as it is now and the commits of its branch. */
export async function listProposals(
  api: GitHubApi,
  place: Place,
  { current, line }: { current: string; line: ReadonlySet<string> },
  signal?: AbortSignal,
): Promise<FoundProposal[]> {
  const pulls = await listPulls(api, { ...place, prefix }, signal);
  const shown = pulls
    .filter(({ branch }) => referencePattern.test(branch.slice(prefix.length)))
    // The open ones wait for a person, so no newer one that is done takes their place.
    .toSorted((a, b) => Number(b.state === 'open') - Number(a.state === 'open'))
    .slice(0, maxListed);
  const versions = readVersions(api, place.repository, signal, line);
  return expecting('read', () =>
    Promise.all(
      shown.map(async (pull) => {
        const reference = pull.branch.slice(prefix.length);
        const change = await versions.change(pull.commit);
        // A correction on top of a proposal can have such a title as well. Its base was never in force.
        if (change?.title.startsWith(titleStart) && !(await versions.extendsProposal(pull.commit))) {
          return describe(pull, change, reference, current);
        }
        return describeAltered(versions, pull, reference, current);
      }),
    ),
  );
}

/**
 * Finds the pull request that an edit has led to, whatever has become of it. The
 * edit is applied once more to the version it was made for, and anything else
 * under this reference is only shown as altered.
 */
export async function findProposal(
  api: GitHubApi,
  place: Place,
  { current, edit, reference }: { current: string; edit: ProjectEdit; reference: string },
  signal?: AbortSignal,
): Promise<EarlierProposal | undefined> {
  const pull = await findPull(api, { ...place, branch: branchOf(reference) }, signal);
  if (pull === undefined) return undefined;
  const versions = readVersions(api, place.repository, signal);
  return expecting<EarlierProposal>('read', async () => {
    const wanted = await applied(versions, edit, pull.commit);
    const change = await versions.change(pull.commit);
    if (!change?.title.startsWith(titleStart) || definitionDigest(change.before) !== edit.base) {
      return { ...(await describeAltered(versions, pull, reference, current)), wanted };
    }
    const found = { ...describe(pull, change, reference, current), wanted };
    // Another definition has the form of a proposal as well, but it is not what this edit leads to.
    const same = change.title.trim() === titleOf(edit) && found.digest === wanted;
    return same ? found : { ...found, altered: 'replaced' };
  });
}

/** The digest that the edit leads to. Undefined if the version it was made for is not below the commit. */
async function applied(versions: Versions, edit: ProjectEdit, commit: string): Promise<string | undefined> {
  const restored = edit.restore === undefined ? undefined : await versions.read(edit.restore);
  for await (const earlier of versions.below(commit)) {
    const files = (await versions.read(earlier))?.files;
    if (files === undefined || definitionDigest(files) !== edit.base) continue;
    return definitionDigest(applyEdit(edit, files, restored?.files));
  }
  return undefined;
}

function describe(
  { state, url }: ProposedPull,
  { after, before }: DefinitionChange,
  reference: string,
  current: string,
): FoundProposal {
  const proposed = definitionDigest(after);
  const base = definitionDigest(before);
  return { url, state: stateOf(state, { base, current, proposed }), digest: proposed, reference };
}

/** Tells what is there now. An open one counts as open, because nothing says any more which version it is for. */
async function describeAltered(
  versions: Versions,
  { commit, state, url }: ProposedPull,
  reference: string,
  current: string,
): Promise<FoundProposal> {
  const made = await versions.read(commit);
  const proposed = made === undefined ? undefined : definitionDigest(made.files);
  return {
    url,
    state: stateOf(state, { base: current, current, proposed: proposed ?? '' }),
    ...(proposed !== undefined && { digest: proposed }),
    reference,
    altered: (await versions.extendsProposal(commit)) ? 'extended' : 'replaced',
  };
}

type Versions = ReturnType<typeof readVersions>;

/**
 * Reads commits, and each one and each content only once, because proposals often
 * share them. The line has the commits of the default branch, as far as they are known.
 */
function readVersions(
  api: GitHubApi,
  repository: string,
  signal: AbortSignal | undefined,
  line: ReadonlySet<string> = new Set(),
) {
  const versions = new Map<string, Promise<Version | undefined>>();
  const blobs = new Map<string, Promise<Uint8Array>>();

  /** Undefined if a name of the definition stands for something other than a file of the usual size. */
  const read = (commit: string): Promise<Version | undefined> =>
    once(versions, commit, async () => {
      const { message, parents, tree } = await readCommit(api, repository, commit, signal);
      const entries = await readTree(api, repository, tree, signal);
      const own = entries.filter(({ path }) => names.includes(path));
      if (!own.every(isReadable)) return undefined;
      const contents = new Map(
        await Promise.all(
          own.map(async ({ oid, path }): Promise<[string, Uint8Array]> => {
            return [path, await once(blobs, oid, () => readBlob(api, repository, oid, signal))];
          }),
        ),
      );
      const others = entries.filter((entry) => !own.includes(entry));
      return {
        files: {
          project: contents.get(definitionFiles.project),
          repositories: contents.get(definitionFiles.repositories),
        },
        // The ID of a directory covers everything below it.
        rest: JSON.stringify(others.map(({ mode, oid, path }) => [path, mode, oid])),
        parents,
        title: typeof message === 'string' ? message : '',
      };
    });

  /** Undefined if the commit has several parents or changes anything besides the definition. */
  async function change(commit: string): Promise<DefinitionChange | undefined> {
    const made = await read(commit);
    if (made === undefined || made.parents.length !== 1) return undefined;
    const base = await read(made.parents[0]);
    if (base === undefined || base.rest !== made.rest) return undefined;
    return { before: base.files, after: made.files, title: made.title };
  }

  /**
   * The commits below one on its branch, the nearest first. The first parent is
   * always the branch itself, also after an update from its target.
   */
  async function* below(commit: string): AsyncGenerator<string> {
    let latest = commit;
    for (let passed = 0; passed < maxBelow; passed++) {
      const earlier = (await read(latest))?.parents.at(0);
      if (earlier === undefined) return;
      yield earlier;
      latest = earlier;
    }
  }

  /** Whether the branch has the commit of a proposal below its latest one. */
  async function extendsProposal(commit: string): Promise<boolean> {
    for await (const earlier of below(commit)) {
      // The branch starts here. The default branch can have the commits of merged proposals.
      if (line.has(earlier)) return false;
      if ((await change(earlier))?.title.startsWith(titleStart)) return true;
    }
    return false;
  }

  return { read, change, below, extendsProposal };
}

function isReadable({ mode, size, type }: TreeEntry): boolean {
  return type === 'blob' && (mode === '100644' || mode === '100755') && size <= maxFile;
}
