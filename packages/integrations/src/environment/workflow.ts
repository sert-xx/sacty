import { parseYaml, type Node } from '@sacty/config/load/yaml';
import { readableVersion } from '@sacty/domain/project/versions';

import { contains } from './nearby.js';

/** The official actions that install a tool, and the input with its version. */
const setups: ReadonlyMap<string, readonly [tool: string, input: string]> = new Map([
  ['actions/setup-go', ['go', 'go-version']],
  ['actions/setup-java', ['java', 'java-version']],
  ['actions/setup-node', ['node', 'node-version']],
  ['actions/setup-python', ['python', 'python-version']],
]);

/** The tools whose version a workflow can tell. */
export const installable: ReadonlySet<string> = new Set([...setups.values()].map(([tool]) => tool));

export function isWorkflow(name: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/.test(name);
}

/**
 * The versions that a GitHub workflow installs, by tool. A workflow that only
 * runs for other files has none, and neither has one that cannot be parsed.
 */
export function workflowVersions(text: string, targets: readonly string[]): Map<string, string[]> {
  const versions = new Map<string, string[]>();
  let workflow: Node;
  try {
    workflow = parseYaml(text);
  } catch {
    return versions;
  }
  if (!concerns(field(workflow, 'on'), targets)) return versions;
  for (const job of values(field(workflow, 'jobs'))) {
    const matrix = field(field(job, 'strategy'), 'matrix');
    for (const step of items(field(job, 'steps'))) {
      const [action] = scalar(field(step, 'uses')).split('@');
      const setup = setups.get(action);
      if (setup === undefined) continue;
      const [tool, input] = setup;
      const known = resolve(field(field(step, 'with'), input), matrix)
        .map(readableVersion)
        .filter((version) => version !== undefined);
      if (known.length > 0) versions.set(tool, [...new Set([...(versions.get(tool) ?? []), ...known])]);
    }
  }
  return versions;
}

/** A matrix lists several versions under a name that the step refers to. */
function resolve(version: Node | undefined, matrix: Node | undefined): string[] {
  const written = scalar(version);
  const name = /^\$\{\{ {0,9}matrix\.([\w-]{1,60}) {0,9}\}\}$/.exec(written)?.[1];
  if (name === undefined) return written.split('\n');
  return items(field(matrix, name)).map(scalar);
}

/** A change or a pull request starts it, unless its path filters exclude every target. */
function concerns(triggers: Node | undefined, targets: readonly string[]): boolean {
  const filters = ['push', 'pull_request'].map((event) => field(triggers, event)).filter(isPresent);
  if (filters.length === 0) return true;
  return filters.some((filter) => {
    const patterns = items(field(filter, 'paths')).map(scalar);
    return patterns.length === 0 || patterns.some((pattern) => touches(pattern, targets));
  });
}

/** Compares only the directories before the first wildcard, which can include too much but never too little. */
function touches(pattern: string, targets: readonly string[]): boolean {
  if (pattern.startsWith('!')) return false;
  const wildcard = pattern.search(/[*?+[{]/);
  const fixed = wildcard < 0 ? pattern : pattern.slice(0, Math.max(0, pattern.lastIndexOf('/', wildcard)));
  return targets.some((target) => contains(target, fixed) || contains(fixed, target));
}

function isPresent(node: Node | undefined): node is Node {
  return node !== undefined;
}

function field(node: Node | undefined, name: string): Node | undefined {
  return node?.kind === 'map' ? node.fields.get(name) : undefined;
}

function values(node: Node | undefined): Node[] {
  return node?.kind === 'map' ? [...node.fields.values()] : [];
}

function items(node: Node | undefined): readonly Node[] {
  return node?.kind === 'list' ? node.items : [];
}

function scalar(node: Node | undefined): string {
  return node?.kind === 'scalar' ? node.text : '';
}
