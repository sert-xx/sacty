import type { RegisteredSource } from '@sacty/application/ports';
import { readDefinition } from '@sacty/config/definition';
import type { Publication } from '@sacty/contracts/backend';
import type { Config } from '@sacty/contracts/config';

import { readFiles, withRegistered } from './open.js';
import type { ProjectOptions } from './open.js';
import { judgeTargets } from './target.js';

export type PublicationTarget = Pick<Publication, 'github' | 'branch'>;

/** False without a proof, also if nothing could be read before the signal was aborted. */
export type TargetCheck = (target: PublicationTarget, signal: AbortSignal) => Promise<boolean>;

/** Many projects have to fit into the time of one publication, without a burst of processes. */
const maxReadings = 4;

/**
 * Tells whether a registered project defines a target now. Every call reads the
 * definitions again, so that a target that was taken out is refused at once. It
 * never opens the repository of a target.
 */
export function createTargetCheck(options: ProjectOptions, config: Config): TargetCheck {
  // Several names for one URL share its definition.
  const names = new Map(Object.entries(config.registrations ?? {}).map(([name, url]) => [url, name]));
  /** In the order of reading, for all targets. One that did not answer in time moves to the end. */
  const sources = new Set([...names].map(([url, name]): RegisteredSource => ({ config, name, url })));
  /** Where a repository was found last. It only saves reading the others and proves nothing. */
  const known = new Map<string, string>();

  return async (target, signal) => {
    if (signal.aborted) return false;
    const unanswered = new Set<RegisteredSource>();
    const defines = async (source: RegisteredSource, limit: AbortSignal): Promise<boolean> => {
      unanswered.add(source);
      try {
        return await definesTarget(options, source, target, limit);
      } finally {
        // A reading that was cut short is no answer. A fault is one.
        if (!limit.aborted) unanswered.delete(source);
      }
    };
    const last = known.get(target.github);
    const ordered = [...sources];
    const likely = ordered.filter(({ url }) => url === last);
    const others = ordered.filter(({ url }) => url !== last);
    const search = async (): Promise<RegisteredSource | undefined> =>
      (await findFirst(likely, defines, signal)) ?? (await findFirst(others, defines, signal));

    // Reading a login can wait for a person, and that does not end with the signal.
    const { promise: aborted, resolve } = Promise.withResolvers<undefined>();
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
    const found = await Promise.race([aborted, search()]);
    if (found !== undefined) {
      known.set(target.github, found.url);
      return true;
    }
    // Only an abort leaves any. Otherwise the same ones would use up the time of every call.
    for (const source of unanswered) {
      sources.delete(source);
      sources.add(source);
      if (known.get(target.github) === source.url) known.delete(target.github);
    }
    return false;
  };
}

/** Ends the other readings at the first hit. One that fails says nothing about the others. */
function findFirst(
  sources: readonly RegisteredSource[],
  matches: (source: RegisteredSource, signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
): Promise<RegisteredSource | undefined> {
  const { promise, resolve } = Promise.withResolvers<RegisteredSource | undefined>();
  const closing = new AbortController();
  const limit = AbortSignal.any([signal, closing.signal]);
  // All readers take from the same iterator.
  const waiting = sources.values();
  const read = async (): Promise<void> => {
    for (const source of waiting) {
      if (limit.aborted) return;
      if (!(await matches(source, limit).catch(() => false))) continue;
      resolve(source);
      closing.abort();
    }
  };
  void Promise.all(Array.from({ length: maxReadings }, read)).then(() => resolve(undefined));
  return promise;
}

/**
 * Follows the same rules as the preview and a request. A target without a branch
 * does not count, because only its repository could tell which one is meant. Nor
 * does one with a local copy, which is not published from an environment.
 */
async function definesTarget(
  options: ProjectOptions,
  registration: RegisteredSource,
  { branch, github }: PublicationTarget,
  signal: AbortSignal,
): Promise<boolean> {
  type Finding = { defined: boolean; fault?: never };
  const found = await withRegistered<Finding>(options, registration, signal, async (project) => {
    const reading = readDefinition(registration.name, await readFiles(project.source));
    if (reading.fault !== undefined) return { fault: reading.fault };
    const { definition } = reading;
    const { fetched, github: repositories } = judgeTargets({ ...project, definition });
    const defined = fetched.some(
      (name) => repositories[name] === github && definition.targets[name].branch === branch,
    );
    return { defined };
  });
  return found.fault === undefined && found.defined;
}
