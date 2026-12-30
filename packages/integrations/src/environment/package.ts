import { posix } from 'node:path';

import type { Survey } from '@sacty/contracts/task';

const reportedScripts = ['test', 'lint', 'typecheck', 'build', 'check'];
// The project supplies the patterns, and each is compared with every package.
const maxPatterns = 256;

/** A dependency that works only with a browser, which no package manager installs. */
export interface BrowserPackage {
  name: string;
  tool: string;
  /**
   * Its tests only run if a check starts the tool by its name. Any test or script
   * can import the other packages, so that nothing shows whether they are used.
   */
  runner?: true;
  /** Its version is another one than that of the tool. */
  unrelated?: true;
}

const browserPackages: readonly BrowserPackage[] = [
  { name: '@playwright/test', tool: 'playwright', runner: true },
  { name: 'cypress', tool: 'cypress', runner: true },
  { name: 'playwright', tool: 'playwright' },
  { name: 'puppeteer', tool: 'chromium', unrelated: true },
];

/** Each entry has the name of a tool and the version as it is written. */
type Written = [tool: string, version: string][];

export interface PackageFacts {
  /** The commands by name. They tell which tools a check needs, and are neither run nor reported. */
  scripts: ReadonlyMap<string, string>;
  /** For whoever works on the package, including its package manager. */
  engines: Written;
  browsers: [dependency: BrowserPackage, version: string][];
}

/** Undefined if the content is not a package definition. */
export function readPackage(text: string): PackageFacts | undefined {
  const content = parseObject(text);
  if (content === undefined) return undefined;
  const { scripts, engines, packageManager, dependencies, devDependencies } = content;
  const manager = /^([a-z]+)@(\d[\d.]*)/.exec(typeof packageManager === 'string' ? packageManager : '');
  return {
    scripts: new Map(texts(scripts)),
    engines: [...texts(engines), ...(manager === null ? [] : texts({ [manager[1]]: manager[2] }))],
    browsers: [...texts(dependencies), ...texts(devDependencies)].flatMap(
      ([name, version]): PackageFacts['browsers'] => {
        const dependency = browserPackages.find((browser) => browser.name === name);
        return dependency === undefined ? [] : [[dependency, version]];
      },
    ),
  };
}

function texts(value: unknown): [name: string, text: string][] {
  if (!isRecord(value)) return [];
  return Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
}

/**
 * Reports the names of common scripts, never their commands, and the workspace
 * directories among the given files. Unusable content is reported as neither.
 */
export function describePackage(
  text: string,
  files: readonly string[],
): Required<Pick<Survey, 'scripts' | 'workspaces'>> {
  const content: Record<string, unknown> = parseObject(text) ?? {};
  const { scripts, workspaces } = content;
  const patterns = workspacePatterns(workspaces);
  return {
    scripts: isRecord(scripts) ? reportedScripts.filter((name) => Object.hasOwn(scripts, name)) : [],
    workspaces: files
      .filter((file) => file.endsWith('/package.json'))
      .map((file) => posix.dirname(file))
      .filter((directory) => patterns.some((pattern) => matches(directory, pattern)))
      .sort(),
  };
}

/** The content of a file that npm reads, or undefined if it is not a JSON object. */
export function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    // npm accepts repeated fields, which the strict parser rejects.
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function workspacePatterns(value: unknown): string[][] {
  const list = isRecord(value) ? value['packages'] : value;
  if (!Array.isArray(list)) return [];
  const patterns: unknown[] = list;
  return patterns
    .filter((pattern) => typeof pattern === 'string')
    .slice(0, maxPatterns)
    .map((pattern) => pattern.replace(/^\.\//, '').replace(/\/$/, '').split('/'));
}

function matches(directory: string, pattern: readonly string[]): boolean {
  const parts = directory.split('/');
  return parts.length === pattern.length && parts.every((part, i) => matchesPart(part, pattern[i] ?? ''));
}

/** Only `*` is special. A regular expression could be made to backtrack for long. */
function matchesPart(name: string, pattern: string): boolean {
  const [head = '', ...middle] = pattern.split('*');
  const tail = middle.pop();
  if (tail === undefined) return name === pattern;
  const end = name.length - tail.length;
  if (end < head.length || !name.startsWith(head) || !name.endsWith(tail)) return false;
  let at = head.length;
  for (const text of middle) {
    const found = name.indexOf(text, at);
    if (found < 0 || found + text.length > end) return false;
    at = found + text.length;
  }
  return true;
}
