import type { ToolNeed } from '@sacty/contracts/job';
import type { Pinned, Task } from '@sacty/contracts/task';

import { within } from '../job/paths.js';
import { conflictingNeeds } from '../project/decision.js';
import { toolName } from '../project/tools.js';
import { shorten } from '../task/text.js';

/** Changed files whose definition asks for another version than the operator has listed. */
export interface PlaceConflict {
  tool: string;
  paths: string[];
  /** The version that the base asks for, the file that states it and the listed version. */
  conflict: string;
  /** The change also edits a file that states the version, so that of the base may no longer apply. */
  edited: boolean;
}

interface Statement {
  need: ToolNeed;
  file: string;
  /** Empty for the root of the project. */
  directory: string;
}

/** The most conflicts that a sentence for people lists. */
const maxListed = 3;

/**
 * Compares the listed tools of the environment with the versions that the base
 * states for the changed files. For each tool, the nearest directory with a
 * version counts. Only a listed version that is known not to fit is reported.
 * Nothing here was measured: the operator lists the versions.
 */
export function conflictingPlaces(
  { candidate, environment: preparation }: Pick<Task, 'candidate' | 'environment'>,
  { environment }: Pick<Pinned, 'environment'>,
): PlaceConflict[] {
  const tools = environment?.tools;
  const listed = new Set(Object.keys(tools ?? {}).map(toolName));
  const changed = candidate?.paths ?? [];
  const statements = (preparation?.survey.needs ?? []).flatMap((need): Statement[] => {
    const file = definitionFile(need);
    if (file === undefined || need.version === undefined || !listed.has(need.tool)) return [];
    return [{ need, file, directory: file.slice(0, Math.max(0, file.lastIndexOf('/'))) }];
  });

  return statements.flatMap(({ need, directory }): PlaceConflict[] => {
    const [conflict] = conflictingNeeds(tools, [need]);
    if (conflict === undefined) return [];
    const others = statements.filter((other) => other.need.tool === need.tool);
    const nearer = others.filter((other) => other.directory.length > directory.length);
    const paths = changed.filter(
      (path) => contains(directory, path) && !nearer.some((other) => contains(other.directory, path)),
    );
    if (paths.length === 0) return [];
    const edited = others.some((other) => other.directory === directory && changed.includes(other.file));
    return [{ tool: need.tool, paths, conflict, edited }];
  });
}

/** Tells a person before the approval which versions the checks say nothing about. */
export function placeNotes(environment: string, conflicts: readonly PlaceConflict[]): string[] {
  const known = conflicts.filter(({ edited }) => !edited);
  const open = conflicts.filter(({ edited }) => edited);
  const notes: string[] = [];
  if (known.length > 0) {
    notes.push(
      `変更した場所に必要な版と、環境 ${environment} に登録した版が合いません。${listConflicts(known)}。検証の結果にかかわらず、必要な版での動作は未確認です。動作に影響する変更なら、合う環境を指定した新しい依頼で確かめてください。`,
    );
  }
  if (open.length > 0) {
    notes.push(
      `版を書いたファイルも変更したため、変更後に必要な版と環境 ${environment} の登録は照合していません。変更前の定義では、${listConflicts(open)}。`,
    );
  }
  return notes;
}

/**
 * Tells a person which definitions now ask for a version that the listed one is
 * known not to fit, because the checks still ran in the environment that was
 * chosen before. `stated` is what the changed files state now. Nothing is said
 * about a version that suits or that nobody can compare.
 */
export function versionNotes(
  { environment: preparation }: Pick<Task, 'environment'>,
  { environment }: Pick<Pinned, 'environment'>,
  stated: readonly ToolNeed[],
): string[] {
  if (preparation === undefined) return [];
  const tools = environment?.tools;
  const before = byDefinition(preparation.survey.needs ?? []);
  const unsuited = [...byDefinition(stated)].flatMap(([key, now]) => {
    const earlier = before.get(key) ?? [];
    // Without an earlier version, the survey may just not have read the file.
    // An earlier conflict is already told by `placeNotes`.
    if (without(earlier, now).length === 0 || conflictingNeeds(tools, earlier).length > 0) return [];
    return conflictingNeeds(tools, without(now, earlier));
  });
  if (unsuited.length === 0) return [];
  return [
    `変更後の版の指定と、環境 ${preparation.name} に登録した版が合いません。${listFirst(unsuited)}。検証はこの環境で実行したため、変更後の版での動作は未確認です。動作に影響する変更なら、合う環境を指定した新しい依頼で確かめてください。`,
  ];
}

/** The stated versions by file and tool. One file can state several, such as a limit of the build. */
function byDefinition(needs: readonly ToolNeed[]): Map<string, ToolNeed[]> {
  const found = new Map<string, ToolNeed[]>();
  for (const need of needs) {
    const file = definitionFile(need);
    if (file === undefined || need.version === undefined) continue;
    const key = `${file}\0${need.tool}`;
    found.set(key, [...(found.get(key) ?? []), need]);
  }
  return found;
}

/** Another spacing is no other version. */
function without(needs: readonly ToolNeed[], others: readonly ToolNeed[]): ToolNeed[] {
  const plain = ({ version = '' }: ToolNeed): string => version.replace(/\s/g, '');
  const known = new Set(others.map(plain));
  return needs.filter((need) => !known.has(plain(need)));
}

function listFirst(items: readonly string[]): string {
  const rest = items.length - maxListed;
  return `${items.slice(0, maxListed).join('、')}${rest > 0 ? `、ほか ${rest} 件` : ''}`;
}

export function listConflicts(conflicts: readonly PlaceConflict[]): string {
  const items = conflicts.map(({ paths: [first, ...others], conflict }) => {
    const more = others.length > 0 ? ` ほか ${others.length} 件` : '';
    return `${shorten(first, 120)}${more}: ${conflict}`;
  });
  return listFirst(items);
}

/** The file that states a need for its directory. What a check or the CI states belongs to no place. */
export function definitionFile({ source }: ToolNeed): string | undefined {
  if (/^検証 \d+(?:、|$)/.test(source) || source.startsWith('.github/')) return undefined;
  // The survey can add a remark, which never contains a path.
  return source.replace(/、[^、/]*$/, '');
}

function contains(directory: string, path: string): boolean {
  return directory === '' || within(path, directory);
}
