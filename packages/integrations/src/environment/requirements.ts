import type { Project } from '@sacty/contracts/config';
import type { ToolNeed } from '@sacty/contracts/job';
import type { Need, Requirements } from '@sacty/domain/project';
import { commandTools } from '@sacty/domain/project/tools';

import { canEnforce, mentions, readStatements, type Statement } from './definitions.js';
import { confirmVersions, extend, type Finding } from './locks.js';
import { findNearby, parentsOf, type Trace } from './nearby.js';
import { readPackage } from './package.js';
import type { DefinitionReader } from './reader.js';
import { installable, isWorkflow, workflowVersions } from './workflow.js';

const maxWorkflows = 8;
/** As long as a need can be when it is sent to a worker. */
const maxVersions = 100;

type Located = Statement & { path: string };

/**
 * Finds out which tools the work on the target needs: from the registered
 * checks, the definitions near the files that may change, and the versions
 * there, in a lock file or in the CI. Nothing of the project is run, and its
 * texts only select from known tools and versions.
 */
export async function findRequirements(
  { allowed_paths: allowed = [], checks, source_paths: sources = [] }: Project,
  names: readonly string[],
  reader: DefinitionReader,
): Promise<Requirements> {
  const [targets = ['']] = [allowed, sources].filter((paths) => paths.length > 0);
  const nearby = findNearby(names, targets);
  const paths = nearby.map(({ path }) => path);
  const stating = (places: readonly string[], tools: readonly string[]): string[] => {
    const directories = new Set(places.flatMap(withParents));
    const known = new Set(tools);
    return names.filter((name) => directories.has(parentsOf(name)[0]) && mentions(name, known));
  };
  const nearbyTools = nearby.map(({ tool }) => tool);
  // A trace can be a source file. Its name is the whole sign, so its text is not fetched.
  const signs = new Set(nearbyTools);
  const definitions = paths.filter((path) => mentions(path, signs));
  // A check runs in the package that it names, wherever the change is.
  const checked = mentionedDirectories(checks).filter((directory) => reader.has(packageIn(directory)));
  // What applies to the whole target comes before the packages inside it.
  const packages = ['', ...checked].map(packageIn);
  await reader.open([...packages, ...stating(targets, nearbyTools), ...definitions]);

  const commands = checks.map((command) =>
    commandTools(command, (name, directory) => {
      const text = reader.text(packageIn(directory));
      return text === undefined ? undefined : readPackage(text)?.scripts.get(name);
    }),
  );
  const used = new Set(commands.flatMap((command) => command.tools));
  const tools = [...new Set([...used, ...nearbyTools])];
  await reader.open(stating([...targets, ...checked, ...paths], tools));

  const evidence = new Evidence(names, reader);
  const stated = [...used].map((tool) => ({
    tool,
    // The arguments of an inspection are private, so a check is named by its number.
    numbers: commands.flatMap((command, index) => (command.tools.includes(tool) ? [index + 1] : [])),
    byChecks: checked.flatMap((directory) => evidence.versions(tool, directory)),
    byTargets: targets.map((target) => evidence.versions(tool, target)),
  }));
  // Checks of another language say nothing about the tests of a package for Node.js.
  const traced = used.has('node') && commands.every((command) => command.traced);
  const isUnused = ({ dependency, tool }: Finding): boolean =>
    traced && dependency?.runner === true && !used.has(tool);
  const found = nearby.flatMap((trace) => evidence.needs(trace));
  const wanted = found.filter((finding) => !isUnused(finding));
  const confirm = await confirmVersions(
    [...stated.flatMap(({ byChecks, byTargets }) => [...byChecks, ...byTargets.flat()]), ...wanted],
    reader,
  );

  const required = new Map<string, Need>();
  const likely = new Map<string, Need>();
  for (const { tool, numbers, byChecks, byTargets } of stated) {
    const label = `検証 ${numbers.join('、')}`;
    const places = byTargets.map((findings) => findings.map(confirm));
    add(required, [{ tool, source: label }, ...byChecks.map(confirm)]);
    add(required, sharedNeeds(places, label));
    add(likely, places.flat());
  }
  add(likely, wanted.map(confirm));

  const versioned = new Set([...required.values(), ...likely.values()].flatMap(versionedTool));
  const unversioned = tools.filter((tool) => installable.has(tool) && !versioned.has(tool));
  if (unversioned.length > 0) add(likely, await pipelineNeeds(unversioned, targets, names, reader));

  // Another dependency can need the same tool in a way that nobody can rule out.
  const wantedTools = new Set(wanted.map(({ tool }) => tool));
  const unused = new Map<string, Need>();
  for (const { tool, version, source } of found.filter(isUnused)) {
    if (!wantedTools.has(tool)) add(unused, [{ tool, ...(version !== undefined && { version }), source }]);
  }

  const hidden = commands.flatMap(({ opaque }, index) => (opaque ? [index + 1] : []));
  const open = [
    ...hidden.map((number) => `検証 ${number} の中で使う道具は、登録されたコマンドからは分かりません`),
    ...evidence.unclear,
    ...(reader.skipped.length > 0
      ? [`定義が多いか大きいため、${reader.skipped.length} 件を読んでいません（${reader.skipped[0]} など）`]
      : []),
  ];
  return {
    required: [...required.values()],
    likely: distinct(likely, required),
    ...(unused.size > 0 && { unused: [...unused.values()] }),
    open,
  };
}

/** Finds what the opened files state, and keeps what nobody can interpret. */
class Evidence {
  readonly #reader: DefinitionReader;
  readonly #files = new Map<string, string[]>();
  readonly #unclear = new Set<string>();

  constructor(names: readonly string[], reader: DefinitionReader) {
    this.#reader = reader;
    for (const name of names) {
      if (reader.text(name) === undefined) continue;
      const [directory = ''] = parentsOf(name);
      this.#files.set(directory, [...(this.#files.get(directory) ?? []), name]);
    }
  }

  get unclear(): string[] {
    return [...this.#unclear];
  }

  /**
   * The versions in the nearest directory that states any, starting at the path
   * itself, and those that the build enforces there or further above.
   */
  versions(tool: string, path: string): Finding[] {
    const stated: Located[] = [];
    const enforced: Located[] = [];
    for (const directory of withParents(path)) {
      const nearest = stated.length === 0;
      const files = (this.#files.get(directory) ?? []).filter((file) => nearest || canEnforce(file));
      for (const item of files.flatMap((file) => this.#statements(file))) {
        if (item.tool !== tool) continue;
        if (item.enforced === true) enforced.push(item);
        else if (nearest) stated.push(item);
      }
    }

    // The version of a dependency can still be in a lock file.
    const usable = stated.filter(
      ({ dependency, version }) => version !== undefined || dependency !== undefined,
    );
    const unclear = stated.find((item) => item.unclear);
    if (usable.length === 0 && unclear !== undefined) {
      this.#unclear.add(`${unclear.path} に書かれた ${tool} の版を判断できません`);
    }
    // No other statement can answer for such a rule.
    for (const item of enforced.filter(({ version }) => version === undefined)) {
      this.#unclear.add(`${item.path} が実行を許す ${tool} の範囲を判断できません`);
    }
    return [...usable, ...enforced].map(findingOf);
  }

  /** What the package or module behind a trace needs, with the browser that its tests use. */
  needs({ tool, path }: Trace): Finding[] {
    const versions = this.versions(tool, path);
    const browsers = this.#statements(path).filter(({ dependency }) => dependency !== undefined);
    return [...(versions.length > 0 ? versions : [{ tool, source: path }]), ...browsers.map(findingOf)];
  }

  #statements(path: string): Located[] {
    const text = this.#reader.text(path);
    if (text === undefined || text === '') return [];
    const statements = readStatements(path, text);
    if (statements === undefined) this.#unclear.add(`${path} の内容を読み取れません`);
    return (statements ?? []).map((statement) => ({ ...statement, path }));
  }
}

function findingOf({ tool, version, dependency, enforced, path }: Located): Finding {
  if (enforced === true) {
    // The remark tells it from the version that the code is compiled for, which can be in the same file.
    if (version !== undefined) return { tool, version, source: extend(path, 'ビルドの実行を許す範囲') };
    return { tool, source: extend(path, '実行を許す範囲を判断できません'), unconfirmed: true };
  }
  return {
    tool,
    ...(version !== undefined && { version }),
    source: path,
    ...(dependency !== undefined && { dependency }),
  };
}

/**
 * What a check needs wherever the change is. If the places state different
 * versions, one of them is enough, because a request can be about one place.
 * Those that state nothing have no say, but a need of all of them, such as a rule
 * of a common parent, always counts. The label of the checks comes first in the
 * source of alternatives, because they belong to none of the places.
 */
function sharedNeeds(places: readonly Need[][], label: string): Need[] {
  const stating = places.filter((needs) => needs.length > 0);
  const lists = new Set(stating.map((needs) => needs.map(({ version = '' }) => version).join('\0')));
  if (lists.size < 2) return stating.flat();

  const keys = stating.map((needs) => new Set(needs.map(keyOf)));
  const isCommon = (need: Need): boolean => keys.every((known) => known.has(keyOf(need)));
  const common = stating[0].filter(isCommon);
  const own = stating.map((needs) => needs.filter((need) => !isCommon(need)));
  // Several statements in one place all count, which a list of alternatives cannot express.
  if (own.some((needs) => needs.length !== 1 || needs[0].version === undefined)) return common;
  const version = [...new Set(own.map(([need]) => need.version))].join(' || ');
  if (version.length > maxVersions) return common;
  const [[{ tool }]] = own;
  const [source, ...others] = new Set(own.map(([need]) => need.source));
  return [...common, { tool, version, source: `${label}、${source} ほか ${others.length} 件` }];
}

/** The CI only adds a version to a tool that is needed anyway. Any of its versions will do. */
async function pipelineNeeds(
  tools: readonly string[],
  targets: readonly string[],
  names: readonly string[],
  reader: DefinitionReader,
): Promise<ToolNeed[]> {
  const workflows = names.filter(isWorkflow).slice(0, maxWorkflows);
  await reader.open(workflows);
  const stated = workflows.map((path) => ({
    path,
    versions: workflowVersions(reader.text(path) ?? '', targets),
  }));
  return tools.flatMap((tool) => {
    const using = stated.filter(({ versions }) => versions.has(tool));
    const version = [...new Set(using.flatMap(({ versions }) => versions.get(tool) ?? []))].join(' || ');
    if (version === '' || version.length > maxVersions) return [];
    const others = using.length > 1 ? ` ほか ${using.length - 1} 件` : '';
    return [{ tool, version, source: `${using[0].path}${others}` }];
  });
}

/** A path that is a file is harmless, because no file has it as its directory. */
function withParents(path: string): string[] {
  return [path, ...parentsOf(path)];
}

function packageIn(directory: string): string {
  return directory === '' ? 'package.json' : `${directory}/package.json`;
}

/** An argument such as "--prefix=apps/shop" can name the package of a check. */
function mentionedDirectories(checks: readonly string[][]): string[] {
  const values = checks.flat().map((argument) => argument.slice(argument.indexOf('=') + 1));
  return values.map((value) => value.replace(/^\.\//, '').replace(/\/$/, '')).filter((value) => value !== '');
}

function add(needs: Map<string, Need>, added: readonly Need[]): void {
  for (const need of added) needs.set(keyOf(need), need);
}

function keyOf({ tool, version = '', source }: ToolNeed): string {
  return `${tool}\0${version}\0${source}`;
}

function versionedTool({ tool, version }: ToolNeed): string[] {
  return version === undefined ? [] : [tool];
}

/** Leaves out what the required needs already say. One file is enough to show that a tool is used. */
function distinct(likely: ReadonlyMap<string, Need>, required: ReadonlyMap<string, Need>): Need[] {
  const shown = new Set([...required.values()].map(({ tool }) => tool));
  const needs: Need[] = [];
  for (const [key, need] of likely) {
    const says = need.version !== undefined || need.unconfirmed === true;
    if (required.has(key) || (!says && shown.has(need.tool))) continue;
    shown.add(need.tool);
    needs.push(need);
  }
  return needs;
}
