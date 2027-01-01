import { validGithubId } from '@sacty/contracts/github';
import { namePattern, referenceFiles, referenceLines } from '@sacty/contracts/config';
import type { Config, Defaults, Project } from '@sacty/contracts/config';
import { comparisonCommand } from '@sacty/domain/job';
import { short } from '@sacty/domain/policy';
import { validateInspections } from '@sacty/domain/project';
import { excluded, inScope, maxChanges, maxPatch, validateSourcePaths } from '@sacty/system/worktree';
import { lookup } from '@sacty/system/worktree/files';

import { each } from './decode.js';
import { validateProjectEnvironments } from './environment.js';
import { resolvePath, validBranch } from './location.js';
import { validatePageTarget } from './page.js';

/** Fills in the omitted fields. It does not judge the result. */
export function resolveProject(fields: Partial<Project>, defaults: Defaults, baseDir: string): Project {
  // The size is only a notice for an orchestrator. Fixed rules need a limit.
  const [files, lines] = defaults.orchestrator ? [0, 0] : [referenceFiles, referenceLines];
  const project: Project = {
    ...fields,
    path: fields.path ? resolvePath(baseDir, fields.path) : '',
    branch: fields.branch ?? (fields.source === 'notes' ? '' : 'main'),
    checks: fields.checks ?? [],
    max_files: fields.max_files || files,
    max_lines: fields.max_lines || lines,
  };
  const allowed = fields.allowed_paths ?? fields.source_paths;
  if (allowed !== undefined) project.allowed_paths = [...allowed];
  return project;
}

/** Checks a resolved project together with the settings that it refers to. */
export function validateProject(project: Project, config: Config): void {
  checkSource(project, config);
  if (project.github !== undefined && !validGithubId(project.github, config.git_access?.github_hosts ?? [])) {
    throw new Error('github は owner/repo で指定してください');
  }
  checkFeatures(project, config.defaults);
  checkNames(project, config);
  validateProjectEnvironments(project, config.environments);
  validateInspections(project);
  if (!validLimit(project.max_files, maxChanges) || !validLimit(project.max_lines, maxPatch)) {
    throw new Error('変更量の上限が不正です');
  }
  checkPaths(project);
  each('pages', project.pages ?? {}, validatePageTarget);
}

function checkSource(project: Project, config: Config): void {
  const { branch, github, path, source } = project;
  if (source === 'notes') {
    checkNotes(project, config.defaults);
    return;
  }
  if (source === 'github') {
    if (!github || path !== '') {
      throw new Error('source: github には github だけを指定し、path は省略してください');
    }
    // Only a shared environment can fetch the source by itself.
    const targets = project.backends?.length ? project.backends : [config.defaults.backend];
    if (targets.some((name) => lookup(config.backends ?? {}, name)?.workspace !== 'task')) {
      throw new Error('GitHub 取得には workspace: task の実行先が必要です');
    }
  } else if (path === '' || excluded(path)) {
    throw new Error('リポジトリのパスが必要です');
  }
  if (!validBranch(branch)) throw new Error('branch が不正です');
}

function checkNotes(project: Project, { orchestrator }: Defaults): void {
  const { allowed_paths: allowed, branch, checks, path, source_paths: sources } = project;
  const repository = path !== '' || branch !== '' || checks.length > 0;
  const range = sources !== undefined || allowed !== undefined;
  if (!orchestrator || repository || range || project.max_files !== 0 || project.max_lines !== 0) {
    throw new Error('source: notes には統括を設定し、Git・変更範囲・検証コマンドを省略してください');
  }
}

function checkFeatures(project: Project, { orchestrator }: Defaults): void {
  const { carry_corrections: carry, comparison, source } = project;
  const judged = source !== 'notes' && Boolean(orchestrator);
  if (comparison !== undefined) {
    if (!judged || !comparisonCommand(comparison.command) || !short(comparison.input, 1600)) {
      throw new Error('comparison には開発プロジェクト、統括、固定した実行コマンドと入力の説明が必要です');
    }
  }
  if (carry && !judged) throw new Error('carry_corrections には開発プロジェクトと統括が必要です');
}

function checkNames(project: Project, config: Config): void {
  const { backends = [], contexts = [] } = project;
  if (contexts.some((name) => lookup(config.contexts ?? {}, name) === undefined)) {
    throw new Error('未定義のコンテキストがあります');
  }
  if (backends.some((name) => lookup(config.backends ?? {}, name) === undefined)) {
    throw new Error('未定義の実行先があります');
  }
  if (Object.keys(project.pages ?? {}).some((name) => !namePattern.test(name))) {
    throw new Error('公開先名を確認してください');
  }
}

function validLimit(limit: number, max: number): boolean {
  return Number.isInteger(limit) && limit >= 0 && limit <= max;
}

function checkPaths({ allowed_paths: allowed, source_paths: sources }: Project): void {
  validateSourcePaths(sources);
  if (allowed === undefined) return;
  // An empty list could mean everything or nothing, so it must be explicit.
  if (allowed.length === 0) {
    throw new Error('allowed_paths が空です。送信範囲の全体で変更を許す場合は項目を省略してください');
  }
  if (!allowed.every((path) => inScope(path, sources))) {
    throw new Error('allowed_paths は送信するソースの範囲内で指定してください');
  }
}
