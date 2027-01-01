import { posix } from 'node:path';

import type { Config, Project } from '@sacty/contracts/config';
import type { ToolNeed } from '@sacty/contracts/job';
import type { Survey } from '@sacty/contracts/task';
import type { Entry } from '@sacty/contracts/worktree';
import { matchTools, type Requirements } from '@sacty/domain/project';
import { capture, fileData, inSources, inventory } from '@sacty/system/worktree';

import { languageOf } from './languages.js';
import { describePlaces, type PlaceNotes } from './notes.js';
import { describePackage } from './package.js';
import { DefinitionReader } from './reader.js';
import { findRequirements } from './requirements.js';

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
  /** The basis for a decision between the candidates of the report. */
  requirements: Requirements;
  /** The given files that the project does not have, each of them once. */
  missing(files: readonly string[]): string[];
  /** What the project says about each of the given paths. It can take one more call, unlike the report. */
  describePlaces(paths: readonly string[]): Promise<PlaceNotes>;
}

interface Source {
  list(): Promise<Entry[]>;
  read(entries: readonly Entry[]): Promise<Map<string, Uint8Array>>;
}

const maxManifests = 64;
const maxGuides = 32;
const maxPipelines = 32;
/** The calls to GitHub that run at the same time. */
const maxCalls = 8;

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
 * and only a few small definitions are opened: those near the paths that the
 * project allows to change, the lock file behind a range that matters, and the
 * CI if they do not state a version. The environments have to be those of one
 * backend. The remote source is needed for a GitHub project only.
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
  const names = entries.map(({ path }) => path);
  const known = new Set(names);
  const missing = (files: readonly string[]): string[] =>
    [...new Set(files)].filter((file) => !known.has(file));

  const reader = new DefinitionReader(entries, (wanted) => readTexts(source, wanted));
  if (entries.some(({ path, size }) => path === 'package.json' && size === 0)) {
    throw new Error('依存定義 package.json が空です。内容を確認してください');
  }
  const requirements = await findRequirements(project, names, reader);
  const root = reader.text('package.json');
  const report: Survey = {
    commit,
    ...describeFiles(entries),
    ...(root === undefined ? { scripts: [], workspaces: [] } : describePackage(root, names)),
    // The contract with a worker has no other field. The source already says what is unconfirmed.
    needs: [...requirements.required, ...requirements.likely].map(
      ({ tool, version, source: stating }): ToolNeed => ({
        tool,
        ...(version !== undefined && { version }),
        source: stating,
      }),
    ),
    ...matchEnvironments(project, environments, requirements, missing),
  };
  return {
    report,
    requirements,
    missing,
    describePlaces: (paths) => describePlaces(paths, names, reader, signal),
  };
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
      read: async (entries) => {
        const files = new Map<string, Uint8Array>();
        for (let start = 0; start < entries.length; start += maxCalls) {
          const group = entries.slice(start, start + maxCalls);
          const contents = await Promise.all(group.map((entry) => remote.manifestFile(github, entry, signal)));
          for (const [index, data] of contents.entries()) files.set(group[index].path, data);
        }
        return files;
      },
    };
  }
  return {
    list: () => inventory(path, commit, { sources, signal }),
    read: async (entries) => {
      const wanted = entries.map((entry) => entry.path);
      const { files } = await capture(path, commit, { sources: wanted, signal });
      return new Map(Object.entries(files).map(([name, file]) => [name, fileData(file)]));
    },
  };
}

async function readTexts(source: Source, entries: readonly Entry[]): Promise<Map<string, string>> {
  const files = await source.read(entries);
  const texts = new Map<string, string>();
  for (const { path, size } of entries) {
    const data = files.get(path);
    if (data?.length !== size) throw new Error('調査した依存定義と取得したサイズが一致しません');
    texts.set(path, Buffer.from(data).toString('utf8'));
  }
  return texts;
}

function describeFiles(entries: readonly Entry[]): Omit<Survey, 'commit'> {
  const names = entries.map(({ path }) => path);
  const found = names.map(languageOf);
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

/** An environment only fails by what is known. What the operator has not stated is reported apart. */
function matchEnvironments(
  project: Project,
  environments: Config['environments'] = {},
  { required, likely }: Requirements,
  missing: SurveyedProject['missing'],
): Required<Pick<Survey, 'candidates' | 'missing' | 'unknown'>> {
  const candidates: string[] = [];
  const unmet: Record<string, string[]> = {};
  const unknown: Record<string, string[]> = {};
  for (const name of project.environments ?? []) {
    // Own properties only: "constructor" is a valid name.
    const environment = Object.hasOwn(environments, name) ? environments[name] : undefined;
    if (environment === undefined) {
      unmet[name] = ['運用設定の environments に登録されていません'];
      continue;
    }
    const { lacking } = matchTools(environment.tools, required);
    const files = missing(environment.requires ?? []);
    if (files.length + lacking.length > 0) {
      unmet[name] = [...files, ...lacking.map((need) => `道具の不足: ${need}`)];
      continue;
    }
    candidates.push(name);
    const match = matchTools(environment.tools, [...required, ...likely]);
    const unclear = [...match.unknown, ...match.unconfirmed];
    if (unclear.length > 0) unknown[name] = unclear;
  }
  return { candidates, missing: unmet, unknown };
}
