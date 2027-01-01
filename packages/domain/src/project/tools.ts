/** What a command tells about its tools. Nothing is run to find out. */
export interface CommandTools {
  tools: string[];
  /** A file of the project does the work, so that it can need more than these tools. */
  opaque: boolean;
  /**
   * Every program behind the command is known, and none of them starts another
   * one. Only then does the absence of a tool show that the command does without it.
   */
  traced: boolean;
}

/** The text of a package script. Undefined if the directory has no such script. */
export type ReadScript = (name: string, directory: string) => string | undefined;

/** The tools behind the names of programs. Whatever ships with a tool counts as that tool. */
const programs: ReadonlyMap<string, readonly string[]> = new Map([
  ['bun', ['bun']],
  ['bundle', ['ruby']],
  ['bunx', ['bun']],
  ['cargo', ['rust']],
  ['composer', ['php', 'composer']],
  ['corepack', ['node']],
  ['cypress', ['cypress']],
  ['deno', ['deno']],
  ['dotnet', ['dotnet']],
  ['go', ['go']],
  ['gofmt', ['go']],
  ['gradle', ['java', 'gradle']],
  ['gradlew', ['java']],
  ['java', ['java']],
  ['javac', ['java']],
  ['make', ['make']],
  ['mvn', ['java', 'maven']],
  ['mvnw', ['java']],
  ['node', ['node']],
  ['npm', ['node']],
  ['npx', ['node']],
  ['php', ['php']],
  ['pip', ['python']],
  ['pip3', ['python']],
  ['playwright', ['playwright']],
  ['pnpm', ['node', 'pnpm']],
  ['python', ['python']],
  ['python3', ['python']],
  ['ruby', ['ruby']],
  ['rustc', ['rust']],
  ['sacty-npm', ['node', 'sacty-npm']],
  ['sacty-playwright', ['playwright']],
  ['swift', ['swift']],
  ['uv', ['python', 'uv']],
  ['yarn', ['node', 'yarn']],
]);

/** Other names under which an operator or a version file can list a tool. */
const aliases: ReadonlyMap<string, string> = new Map([
  ['golang', 'go'],
  ['jdk', 'java'],
  ['mvn', 'maven'],
  ['nodejs', 'node'],
  ['openjdk', 'java'],
  ['python3', 'python'],
]);

/** A package can list them for its tests in a browser, which many changes to it do without. */
export const browserTools: ReadonlySet<string> = new Set(['chromium', 'cypress', 'playwright']);

/** Part of every work image, so that nobody has to list them. */
const basics: ReadonlySet<string> = new Set(['cat', 'diff', 'echo', 'git', 'grep', 'rg', 'test', 'true']);
const shells: ReadonlySet<string> = new Set(['bash', 'dash', 'sh']);
/** They only prepare the start of the command that follows. */
const launchers: ReadonlySet<string> = new Set(['cross-env', 'env', 'sacty-playwright']);
const packageRunners: ReadonlySet<string> = new Set(['bunx', 'npx']);
const packageManagers: ReadonlySet<string> = new Set(['bun', 'npm', 'pnpm', 'yarn']);
/** The scripts that npm starts without "run". */
const npmScripts: ReadonlySet<string> = new Set(['restart', 'start', 'stop', 'test']);
const directoryOptions: ReadonlySet<string> = new Set(['--cwd', '--dir', '--prefix', '-C']);
/** Their value can also be a package name, which is not a directory and is then not found. */
const workspaceOptions: ReadonlySet<string> = new Set(['--filter', '--workspace', '-F', '-w']);
/** They run the scripts of packages that the command does not name. */
const everywhereOptions: ReadonlySet<string> = new Set(['--recursive', '--workspaces', '-r', '-ws']);
/** Programs that only check, compile or test code, as opposed to those that run a list of tasks. */
const leaves: ReadonlySet<string> = new Set([
  'ava',
  'biome',
  'cargo',
  'cypress',
  'eslint',
  'go',
  'gofmt',
  'javac',
  'jest',
  'mocha',
  'oxlint',
  'playwright',
  'prettier',
  'rustc',
  'tsc',
  'vitest',
]);
/** Programs that run any file of the project, unless this argument selects tests or a module. */
const interpreters: ReadonlyMap<string, string> = new Map([
  ['node', '--test'],
  ['python', '-m'],
  ['python3', '-m'],
  ['tsx', '--test'],
]);

/** One name for each tool, however it is written. */
export function toolName(name: string): string {
  const lower = name.toLowerCase();
  return aliases.get(lower) ?? lower;
}

/**
 * The tools that a registered command starts, also through the package scripts
 * that it names. A program that a script starts and that is not known here is
 * assumed to come from an installed package. The command itself has no such
 * excuse: its program has to be in the image.
 */
export function commandTools(command: readonly string[], readScript: ReadScript): CommandTools {
  const found = new Set<string>();
  const visited = new Set<string>();
  let opaque = false;
  let traced = true;

  function visitScript(name: string, directory: string): void {
    const key = `${directory}\0${name}`;
    if (visited.has(key)) return;
    visited.add(key);
    const text = readScript(name, directory);
    if (text === undefined) opaque = true;
    // npm also runs the scripts that are named after this one.
    const texts = [readScript(`pre${name}`, directory), text, readScript(`post${name}`, directory)];
    for (const words of texts.flatMap((part) => splitScript(part ?? ''))) visit(words, directory, true);
  }

  function visitManager(manager: string, words: readonly string[], here: string): void {
    const { directory, rest, several } = packageCall(words, here);
    if (several) traced = false;
    const [verb = '', name = ''] = rest;
    if (verb === 'exec' || verb === 'dlx' || verb === 'x') visit(rest.slice(1), directory, true);
    else if (verb === 'run' || verb === 'run-script') visitScript(name, directory);
    else if (npmScripts.has(verb) && manager !== 'bun') visitScript(verb, directory);
    // The other two start a script or an installed program by its name alone.
    else if ((manager === 'pnpm' || manager === 'yarn') && programs.has(verb)) visit(rest, directory, true);
    else if ((manager === 'pnpm' || manager === 'yarn') && verb !== '') visitScript(verb, directory);
    else traced = false;
  }

  function visit(words: readonly string[], directory: string, installed: boolean): void {
    const [program, ...rest] = words;
    if (program === undefined) return;
    if (/^\w+=/.test(program)) return visit(rest, directory, installed);
    const name = program.slice(program.lastIndexOf('/') + 1);
    const known = programs.get(name);
    for (const tool of known ?? []) found.add(tool);

    if (shells.has(name)) {
      opaque = true;
      const [option = '', script = ''] = rest;
      const inline = /^-[a-z]*c$/.test(option) ? script : '';
      for (const inner of splitScript(inline)) visit(inner, directory, true);
    } else if (launchers.has(name)) {
      visit(withoutOptions(rest), directory, installed);
    } else if (packageRunners.has(name)) {
      visit(withoutOptions(rest), directory, true);
    } else if (name === 'sacty-npm') {
      for (const inner of splitAt(rest, '--then')) visit(inner, directory, true);
    } else if (packageManagers.has(name)) {
      visitManager(name, rest, directory);
    } else if (name === 'make') {
      opaque = true;
    } else {
      if (!worksAlone(name, rest)) traced = false;
      if (known !== undefined || basics.has(name) || program.includes('node_modules/.bin/')) return;
      if (program.includes('/')) opaque = true;
      else if (!installed) found.add(toolName(name));
    }
  }

  visit(command, '', false);
  return { tools: [...found].sort(), opaque, traced: traced && !opaque };
}

function worksAlone(name: string, args: readonly string[]): boolean {
  const selection = interpreters.get(name);
  if (selection !== undefined) return args.includes(selection);
  return leaves.has(name) || basics.has(name);
}

/** The subcommand of a package manager with its arguments, and the package it is for. */
interface PackageCall {
  directory: string;
  rest: string[];
  /** It is for more packages than this one. */
  several: boolean;
}

function packageCall(words: readonly string[], here: string): PackageCall {
  let directory = here;
  let several = false;
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '--') {
      rest.push(...words.slice(i + 1));
      break;
    }
    if (!word.startsWith('-')) {
      rest.push(word);
      continue;
    }
    const [option, value] = word.split('=', 2);
    if (everywhereOptions.has(option)) several = true;
    if (!directoryOptions.has(option) && !workspaceOptions.has(option)) continue;
    if (directory !== here) several = true;
    directory = joinDirectory(here, value ?? words[++i] ?? '');
  }
  return { directory, rest, several };
}

function joinDirectory(here: string, there: string): string {
  const parts = [...here.split('/'), ...there.split('/')].filter((part) => part !== '' && part !== '.');
  return parts.join('/');
}

function withoutOptions(words: readonly string[]): readonly string[] {
  const start = words.findIndex((word) => !word.startsWith('-'));
  return start < 0 ? [] : words.slice(start);
}

function splitAt(words: readonly string[], separator: string): string[][] {
  const groups: string[][] = [[]];
  for (const word of words) {
    if (word === separator) groups.push([]);
    else groups[groups.length - 1].push(word);
  }
  return groups;
}

/**
 * The commands in a line for a shell. Quotes keep a word together, and all else
 * that a shell would do is ignored. It is enough to recognize known programs.
 */
function splitScript(text: string): string[][] {
  const words = text.match(/"[^"]*"|'[^']*'|[;&|()\n]+|[^\s;&|()"']+/g) ?? [];
  const commands: string[][] = [[]];
  for (const word of words) {
    if (/^[;&|()\n]/.test(word)) commands.push([]);
    else commands[commands.length - 1].push(word.replace(/^["']|["']$/g, ''));
  }
  return commands;
}
