import { posix } from 'node:path';

import { type Instructions, maxPlaces, type ToolNeed, type WorkPlace } from '@sacty/contracts/job';
import type { Survey } from '@sacty/contracts/task';
import { lookup } from '@sacty/domain/policy/shape';

/** Whatever no other place covers. As a directory, it holds every file. */
export const projectRoot = '.';

/**
 * Assigns the needs of a survey to the places that the task may change, so that
 * the tools of one place do not look like a condition for work on another. A
 * place is a permitted path or a package inside one. Only recorded names are
 * compared, and nothing is read.
 *
 * What a check or a definition above the places states stays apart, because it
 * can apply to any of them. There are no places if the survey cannot tell them
 * apart, or if there are too many to choose from.
 */
export function placeNeeds(
  survey: Survey,
  allowed: readonly string[] = [projectRoot],
): Pick<Instructions, 'needs' | 'places'> {
  const { manifests = [], needs = [], place_notes: described = {} } = survey;
  // Without a definition beside it, a source file only stands for the place around it.
  const defined = new Set(manifests.map((file) => posix.dirname(file)));
  const packages = needs
    .map(({ source }) => posix.dirname(source))
    .filter((directory) => defined.has(directory) && allowed.some((path) => contains(path, directory)));
  const paths = [...new Set([...allowed, ...packages])];

  const owner = (file: string): string => {
    const around = paths.filter((path) => path !== projectRoot && contains(path, file));
    return around.sort((a, b) => b.length - a.length).at(0) ?? projectRoot;
  };
  const shared = needs.filter(({ source }) => owner(source) === projectRoot);
  if (paths.length < 2 || paths.length > maxPlaces || shared.length === needs.length) {
    return { needs: survey.needs };
  }
  const places = paths.map((path): WorkPlace => {
    const own = path === projectRoot ? [] : needs.filter(({ source }) => owner(source) === path);
    // The survey names a tool without a version only once, so a definition can be the only sign of it.
    const definitions = manifests.filter((file) => owner(file) === path);
    const notes = lookup(described, path);
    return {
      path,
      ...(own.length > 0 && { needs: own }),
      ...(definitions.length > 0 && { definitions }),
      ...(notes !== undefined && { notes }),
    };
  });
  return { needs: shared, places };
}

/**
 * The needs that are stated above the chosen places and for no other one. If a
 * place below the same definition is left out, nobody can tell whose need it is.
 * The versions of the CI are above no place, because they only show what is
 * tried there. Expects the needs and places as they were offered.
 */
export function needsAbove(
  { needs = [], places = [] }: Pick<Instructions, 'needs' | 'places'>,
  chosen: readonly string[],
): ToolNeed[] {
  return needs.filter(({ source }) => {
    const below = places.filter(({ path }) => contains(posix.dirname(source), path));
    return below.length > 0 && below.every(({ path }) => chosen.includes(path));
  });
}

function contains(directory: string, name: string): boolean {
  return directory === projectRoot || name === directory || name.startsWith(`${directory}/`);
}
