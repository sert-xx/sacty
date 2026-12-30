import { posix } from 'node:path';

import type { Config, Project } from '@sacty/contracts/config';
import type { Survey } from '@sacty/contracts/task';
import type { Entry } from '@sacty/contracts/worktree';
import { capture, fileData, inSources, inventory } from '@sacty/system/worktree';

import { describePackage } from './package.js';

/** Reads a project that has no repository on this host, always at a fixed version. */
export interface RemoteSource {
  /** Lists files without opening them. All files if no sources are given. */
  inventory(
    repository: string,
    commit: string,
    sources: readonly string[] | undefined,
    signal?: AbortSignal,
  ): Promise<Entry[]>;
  manifestFile(repository: string, entry: Entry, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface SurveyedProject {
  report: Survey;
  /** The given files that the project does not have, each of them once. */
  missing(files: readonly string[]): string[];
}

interface Source {
  list(): Promise<Entry[]>;
  read(entry: Entry): Promise<Uint8Array>;
}

const maxPackage = 256 * 1024;
const maxManifests = 64;
const maxGuides = 32;
const maxPipelines = 32;

const languages: ReadonlyMap<string, string> = new Map([
  ['.ts', 'TypeScript'],
  ['.tsx', 'TypeScript'],
  ['.js', 'JavaScript'],
  ['.jsx', 'JavaScript'],
  ['.mjs', 'JavaScript'],
  ['.cjs', 'JavaScript'],
  ['.go', 'Go'],
  ['.rs', 'Rust'],
  ['.py', 'Python'],
  ['.rb', 'Ruby'],
  ['.java', 'Java'],
  ['.kt', 'Kotlin'],
  ['.cs', 'C#'],
  ['.php', 'PHP'],
  ['.swift', 'Swift'],
  ['.c', 'C'],
  ['.cpp', 'C++'],
]);

const manifests: ReadonlySet<string> = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'go.mod',
  'go.sum',
  'go.work',
  'pyproject.toml',
  'requirements.txt',
  'uv.lock',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'Dockerfile',
  'Makefile',
]);

const guides: ReadonlySet<string> = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'biome.json',
  'eslint.config.mjs',
  '.editorconfig',
]);

/**
 * Reports facts and choices about one commit. Nothing from the project is run,
 * and only the package.json at its root is opened. The remote source is needed
 * for a GitHub project only.
 */
export async function inspectProject(
  project: Project,
  commit: string,
  environments: Config['environments'],
  remote?: RemoteSource,
  signal?: AbortSignal,
): Promise<SurveyedProject> {
  const source = openSource(project, commit, remote, signal);
  const entries = (await source.list()).filter(({ path }) => inSources(path, project.source_paths));
  const names = new Set(entries.map(({ path }) => path));
  const missing = (files: readonly string[]): string[] =>
    [...new Set(files)].filter((file) => !names.has(file));

  const report: Survey = { commit, ...describeFiles(entries), scripts: [], workspaces: [] };
  const root = entries.find(({ path }) => path === 'package.json');
  if (root !== undefined && root.size <= maxPackage) {
    Object.assign(report, describePackage(await readManifest(source, root), [...names]));
  }
  return { report: { ...report, ...matchEnvironments(project, environments, missing) }, missing };
}

function openSource(
  { source, path, github = '', source_paths: sources }: Project,
  commit: string,
  remote: RemoteSource | undefined,
  signal: AbortSignal | undefined,
): Source {
  if (source === 'github') {
    if (remote === undefined) throw new Error('GitHub のプロジェクト調査を利用できません');
    return {
      list: () => remote.inventory(github, commit, sources, signal),
      read: (entry) => remote.manifestFile(github, entry, signal),
    };
  }
  return {
    list: () => inventory(path, commit, { sources, signal }),
    read: async (entry) => {
      const { files } = await capture(path, commit, { sources: [entry.path], signal });
      const file = files[entry.path];
      return file === undefined ? new Uint8Array() : fileData(file);
    },
  };
}

async function readManifest(source: Source, entry: Entry): Promise<string> {
  if (entry.size < 1) throw new Error(`依存定義 ${entry.path} が空です。内容を確認してください`);
  const data = await source.read(entry);
  if (data.length !== entry.size) {
    throw new Error('調査した依存定義と取得したサイズが一致しません');
  }
  return Buffer.from(data).toString('utf8');
}

function describeFiles(entries: readonly Entry[]): Omit<Survey, 'commit'> {
  const names = entries.map(({ path }) => path);
  const found = names.map((name) => languages.get(posix.extname(name)));
  return {
    files: entries.length,
    bytes: entries.reduce((total, { size }) => total + size, 0),
    languages: [...new Set(found.filter((language) => language !== undefined))].sort(),
    manifests: names.filter((name) => manifests.has(posix.basename(name))).slice(0, maxManifests),
    tests: names.filter(isTest).length,
    ci: names.filter(isPipeline).slice(0, maxPipelines),
    guides: names.filter((name) => guides.has(posix.basename(name))).slice(0, maxGuides),
  };
}

function isTest(name: string): boolean {
  const base = posix.basename(name);
  return /\.(?:spec|test)\.|^test_|_test\.(?:go|py)$/.test(base);
}

function isPipeline(name: string): boolean {
  return (
    name.startsWith('.github/workflows/') ||
    ['.gitlab-ci.yml', 'Jenkinsfile', '.circleci/config.yml'].includes(name)
  );
}

function matchEnvironments(
  project: Project,
  environments: Config['environments'] = {},
  missing: SurveyedProject['missing'],
): Required<Pick<Survey, 'candidates' | 'missing'>> {
  const candidates: string[] = [];
  const unmet: Record<string, string[]> = {};
  for (const name of project.environments ?? []) {
    // Own properties only: "constructor" is a valid name.
    const environment = Object.hasOwn(environments, name) ? environments[name] : undefined;
    if (environment === undefined) throw new Error('未登録の作業環境です');
    const files = missing(environment.requires ?? []);
    if (files.length === 0) candidates.push(name);
    else unmet[name] = files;
  }
  return { candidates, missing: unmet };
}
