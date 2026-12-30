import { posix } from 'node:path';

import type { ToolNeed } from '@sacty/contracts/job';
import type { Delta } from '@sacty/contracts/worktree';
import { toolName } from '@sacty/domain/project/tools';
import { readableVersion } from '@sacty/domain/project/versions';
import { fileData } from '@sacty/system/worktree';

import { readPom } from './maven.js';
import { type BrowserPackage, readPackage } from './package.js';

/** What one file says about a tool. */
export interface Statement {
  tool: string;
  version?: string;
  /** Something is written in place of a version, but nobody can compare it. */
  unclear?: true;
  /** The package itself needs the tool because of this dependency, whoever works on it. */
  dependency?: BrowserPackage;
  /**
   * The build refuses every other version. This holds beside any other statement,
   * and for the modules below the file too.
   */
  enforced?: true;
}

interface Definition {
  tool: string;
  name: RegExp;
  version?: RegExp;
  /** The language level of the code, which every later release accepts too. */
  minimum?: true;
}

// The files come from the project. Every repetition in these patterns is either
// bounded or stays on one line, so that no content can make them backtrack.
const definitions: readonly Definition[] = [
  { tool: 'node', name: /^package\.json$/ },
  { tool: 'go', name: /^go\.(?:mod|work)$/, version: /^go[ \t]+([\d.]{1,20})/m, minimum: true },
  {
    tool: 'python',
    name: /^pyproject\.toml$/,
    version: /^(?:requires-python|python)[ \t]*=[ \t]*["']([^"'\n]{1,60})["']/m,
  },
  { tool: 'python', name: /^(?:Pipfile|requirements\.txt|setup\.(?:cfg|py))$/ },
  { tool: 'java', name: /^pom\.xml$/ },
  { tool: 'java', name: /^build\.gradle(?:\.kts)?$/, version: /JavaLanguageVersion\.of\((\d{1,3})\)/ },
  {
    tool: 'rust',
    name: /^Cargo\.toml$/,
    version: /^rust-version[ \t]*=[ \t]*"([\d.]{1,20})"/m,
    minimum: true,
  },
  { tool: 'ruby', name: /^Gemfile$/, version: /^ruby[ \t]+["']([^"'\n]{1,60})["']/m },
  { tool: 'php', name: /^composer\.json$/ },
  { tool: 'dotnet', name: /\.(?:csproj|fsproj|sln)$/ },
  { tool: 'swift', name: /^Package\.swift$/ },
];

/** They only name a version. The project does not need the tool because of them. */
const versionFiles: ReadonlyMap<string, string> = new Map([
  ['.go-version', 'go'],
  ['.java-version', 'java'],
  ['.node-version', 'node'],
  ['.nvmrc', 'node'],
  ['.python-version', 'python'],
  ['.ruby-version', 'ruby'],
]);
const toolList = '.tool-versions';

function definitionOf(path: string): Definition | undefined {
  const base = posix.basename(path);
  return definitions.find(({ name }) => name.test(base));
}

/** The tool of the package or module that a file defines. */
export function definedTool(path: string): string | undefined {
  return definitionOf(path)?.tool;
}

/** Whether the text of a file can state a version of a tool. Of any other file, the name says it all. */
export function mentions(path: string, tools: ReadonlySet<string>): boolean {
  const base = posix.basename(path);
  if (base === 'package.json' || base === toolList) return true;
  if (canEnforce(path)) return tools.has('java');
  const definition = definitionOf(path);
  const tool = versionFiles.get(base) ?? (definition?.version === undefined ? undefined : definition.tool);
  return tool !== undefined && tools.has(tool);
}

/** Whether a file can have rules that hold for the modules below it too. */
export function canEnforce(path: string): boolean {
  return posix.basename(path) === 'pom.xml';
}

/** What a file states, or undefined if its content is not usable. */
export function readStatements(path: string, text: string): Statement[] | undefined {
  const base = posix.basename(path);
  if (base === 'package.json') return packageStatements(text);
  if (canEnforce(path)) return pomStatements(text);
  if (base === toolList) {
    return lines(text).map((line) => {
      const [name = '', version = ''] = line.split(/\s+/);
      return stated(toolName(name), version);
    });
  }
  const tool = versionFiles.get(base);
  if (tool !== undefined) {
    const [version] = lines(text);
    return version === undefined ? [] : [stated(tool, version)];
  }

  const definition = definitionOf(path);
  const version = definition?.version?.exec(text)?.[1];
  if (definition === undefined || version === undefined) return [];
  return [stated(definition.tool, definition.minimum === true ? `>=${version}` : version)];
}

/**
 * The versions that changed definitions state now, read as in a survey. The
 * versions of dependencies are left out, because only a lock file fixes them. A
 * deleted file or an unclear version states nothing.
 */
export function statedVersions(delta: Delta): ToolNeed[] {
  return Object.entries(delta).flatMap(([path, file]): ToolNeed[] => {
    if (file === null) return [];
    const statements = readStatements(path, fileData(file).toString('utf8')) ?? [];
    return statements.flatMap(({ tool, version, dependency }) =>
      version === undefined || dependency !== undefined ? [] : [{ tool, version, source: path }],
    );
  });
}

function packageStatements(text: string): Statement[] | undefined {
  const facts = readPackage(text);
  if (facts === undefined) return undefined;
  return [
    ...facts.engines.map(([tool, version]) => stated(toolName(tool), version)),
    ...facts.browsers.map(([dependency, written]): Statement => {
      const { tool, unrelated } = dependency;
      // A tag or a reference to the workspace is common here. The lock file tells more.
      const version = unrelated === true ? undefined : readableVersion(written);
      return { tool, dependency, ...(version !== undefined && { version }) };
    }),
  ];
}

function pomStatements(text: string): Statement[] {
  const { release, allowed } = readPom(text);
  return [
    ...(release === undefined ? [] : [stated('java', `>=${release}`)]),
    ...allowed.map((range = ''): Statement => ({ ...stated('java', range), enforced: true })),
  ];
}

/** Some lists put the vendor in front, such as "temurin-21.0.2". */
function stated(tool: string, written: string): Statement {
  const version = readableVersion(written.replace(/^[a-z]{1,20}-(?=\d)/i, ''));
  return version === undefined ? { tool, unclear: true } : { tool, version };
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter((line) => line !== '');
}
