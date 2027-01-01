import { posix } from 'node:path';

import { definedTool } from './definitions.js';
import { sourceTool } from './languages.js';

/** A file that shows that a tool is needed. */
export interface Trace {
  tool: string;
  path: string;
}

/** They hold copies and samples, which say nothing about the project itself. */
const foreign: ReadonlySet<string> = new Set([
  '__fixtures__',
  'fixture',
  'fixtures',
  'node_modules',
  'testdata',
  'third_party',
  'vendor',
]);

/**
 * The definitions of the packages and modules that the given files belong to.
 * Those inside a target always count. Of those above it, only the nearest one
 * for each language in the target does, so that another part of the repository
 * has no influence. An empty target stands for the whole project.
 */
export function findNearby(names: readonly string[], targets: readonly string[]): Trace[] {
  const definitions = definitionsByDirectory(names);
  const found = new Map<string, Trace>();
  const add = (traces: readonly Trace[]): void => {
    for (const trace of traces) found.set(`${trace.tool}\0${trace.path}`, trace);
  };
  const nearest = (target: string, accepts: (trace: Trace) => boolean): Trace[] => {
    const above = parentsOf(target).map((directory) => definitions.get(directory)?.filter(accepts) ?? []);
    return above.find((traces) => traces.length > 0) ?? [];
  };

  for (const target of targets) {
    const inside = names.filter((name) => contains(target, name) && !isForeign(name, target));
    const own = inside.flatMap(definitionTrace);
    const languages = new Map<string, Trace>();
    for (const path of inside) {
      const tool = sourceTool(path);
      if (tool !== undefined && !languages.has(tool)) languages.set(tool, { tool, path });
    }
    const outside = [...languages.keys()]
      .filter((tool) => !own.some((trace) => trace.tool === tool))
      .flatMap((tool) => nearest(target, (trace) => trace.tool === tool));
    const defined = [...own, ...outside];
    // Without any definition, the files themselves are the only sign.
    add(defined.length > 0 ? defined : [...languages.values()]);
  }
  // Documents or a new directory. Whatever is defined above them may apply.
  if (found.size === 0) add(targets.flatMap((target) => nearest(target, () => true)));
  // Those that apply to the most files come first, in case that not all of them can be read.
  return [...found.values()].sort((a, b) => parentsOf(a.path).length - parentsOf(b.path).length);
}

/** The directories above a path, the nearest one first and the root as an empty text. */
export function parentsOf(path: string): string[] {
  const parents: string[] = [];
  for (let at = path; at !== '';) {
    at = at.includes('/') ? posix.dirname(at) : '';
    parents.push(at);
  }
  return parents;
}

export function contains(target: string, name: string): boolean {
  return target === '' || name === target || name.startsWith(`${target}/`);
}

function isForeign(name: string, target: string): boolean {
  const relative = target === '' ? name : name.slice(target.length + 1);
  return relative
    .split('/')
    .slice(0, -1)
    .some((part) => foreign.has(part));
}

function definitionTrace(path: string): Trace[] {
  const tool = definedTool(path);
  return tool === undefined ? [] : [{ tool, path }];
}

function definitionsByDirectory(names: readonly string[]): Map<string, Trace[]> {
  const directories = new Map<string, Trace[]>();
  for (const trace of names.flatMap(definitionTrace)) {
    const [directory = ''] = parentsOf(trace.path);
    const traces = directories.get(directory);
    if (traces === undefined) directories.set(directory, [trace]);
    else traces.push(trace);
  }
  return directories;
}
