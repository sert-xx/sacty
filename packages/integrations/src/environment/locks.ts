import { posix } from 'node:path';

import type { Need } from '@sacty/domain/project';
import { exactVersion, versionFits } from '@sacty/domain/project/versions';

import { parentsOf } from './nearby.js';
import { type BrowserPackage, isRecord, parseObject } from './package.js';
import type { DefinitionReader } from './reader.js';

/** A need as a file states it. With a dependency, the source is the definition of its package. */
export interface Finding extends Need {
  dependency?: BrowserPackage;
}

/** npm ignores the second one beside the first one. */
const npmLocks = ['npm-shrinkwrap.json', 'package-lock.json'];
/** They fix the versions too, but their formats are not read here. */
const otherLocks = ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock'];
/** As long as a source can be when it is sent to a worker. */
const maxSource = 1024;

/**
 * Opens the lock files behind the findings. The result replaces the range of a
 * dependency by the version that the nearest one fixes, because an environment
 * has to suit what gets installed. A range that stays is marked as unconfirmed.
 */
export async function confirmVersions(
  findings: readonly Finding[],
  reader: DefinitionReader,
): Promise<(finding: Finding) => Need> {
  const paths = findings.filter(needsLock).flatMap(({ source }) => nearestLock(source, reader) ?? []);
  const readable = [...new Set(paths)].filter((path) => npmLocks.includes(posix.basename(path)));
  await reader.openLocks(readable);
  const locks = new Map(readable.map((path) => [path, parseObject(reader.text(path) ?? '')]));

  return (finding) => {
    const { dependency, ...need } = finding;
    if (dependency === undefined) return need;
    const { tool, version, source } = need;
    const unconfirmed = (reason: string): Need => ({
      ...need,
      source: extend(source, reason),
      unconfirmed: true,
    });
    if (dependency.unrelated === true) return unconfirmed(`${dependency.name} に合う版は分かりません`);
    if (!needsLock(finding)) return need;

    const path = nearestLock(source, reader);
    if (path === undefined) return unconfirmed('版を固定するロックファイルが見つかりません');
    const member = posix.relative(directoryOf(path), directoryOf(source));
    // The source has to stay in the directory of the package, which others derive from its text.
    const lock = `${member === '' ? '' : '上位の '}${posix.basename(path)}`;
    const fixed = lockedVersion(dependency.name, member, locks.get(path));
    if (fixed === undefined) return unconfirmed(`${lock} で固定した版を確認できません`);
    // npm refuses to install such a pair, so that neither of them tells the version.
    if (version !== undefined && versionFits(tool, version, fixed) === false) {
      return unconfirmed(`${lock} の ${fixed} と食い違います`);
    }
    return { tool, version: fixed, source: extend(source, lock) };
  };
}

/** An exact version in the definition itself leaves nothing to look up. */
function needsLock({ dependency, version }: Finding): boolean {
  if (dependency === undefined || dependency.unrelated === true) return false;
  return version === undefined || !exactVersion(version);
}

/**
 * The lock file that applies to a package definition. If there is one of another
 * package manager beside that of npm, nobody can tell which one is in use, so
 * the one that is not read comes first.
 */
function nearestLock(definition: string, reader: DefinitionReader): string | undefined {
  for (const directory of parentsOf(definition)) {
    const paths = [...otherLocks, ...npmLocks].map((name) => posix.join(directory, name));
    const found = paths.find((path) => reader.has(path));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The version that npm installs for the package in the given directory below the lock file. */
function lockedVersion(
  name: string,
  member: string,
  { packages, dependencies }: Record<string, unknown> = {},
): string | undefined {
  let entry: unknown;
  if (isRecord(packages)) {
    // Otherwise, the lock file belongs to other packages than this one.
    if (member !== '' && !Object.hasOwn(packages, member)) return undefined;
    // Node.js looks for an installed package in the same order.
    const places = [member, ...parentsOf(member)].map((at) => posix.join(at, 'node_modules', name));
    entry = places.map((place) => packages[place]).find((found) => found !== undefined);
  } else if (member === '' && isRecord(dependencies)) {
    // The first format of npm, which knows no other packages in the same repository.
    entry = dependencies[name];
  }
  const version = isRecord(entry) ? entry['version'] : undefined;
  return typeof version === 'string' && exactVersion(version) ? version : undefined;
}

function directoryOf(path: string): string {
  return parentsOf(path)[0] ?? '';
}

/** The remark contains no path of its own. A very long source leaves no room for it. */
export function extend(source: string, remark: string): string {
  const extended = `${source}、${remark}`;
  return extended.length > maxSource ? source : extended;
}
