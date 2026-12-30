import type { Config, Environment, Project } from '@sacty/contracts/config';
import { validateChecks } from '@sacty/domain/job';
import { short } from '@sacty/domain/policy';
import { inSources, validateSourcePaths } from '@sacty/system/worktree';
import { lookup } from '@sacty/system/worktree/files';

import { validImage } from './backend.js';

type Commands = readonly (readonly string[])[];

function includes(commands: Commands, command: readonly string[]): boolean {
  const wanted = JSON.stringify(command);
  return commands.some((item) => JSON.stringify(item) === wanted);
}

export function validateEnvironment(environment: Environment, contexts: Config['contexts']): void {
  const { checks = [], context, description, image, requires } = environment;
  if (!validImage(image) || (description !== undefined && !short(description, 300))) {
    throw new Error('用途とイメージを確認してください');
  }
  if (checks.length > 0) validateChecks(checks);
  validateChangeChecks(environment, checks);
  if (context !== undefined && lookup(contexts ?? {}, context) === undefined) {
    throw new Error('context に登録済みの規約を指定してください');
  }
  try {
    validateSourcePaths(requires);
  } catch (error) {
    throw new Error('requires に識別ファイルの相対パスを指定してください', { cause: error });
  }
}

/** The conditional checks count towards the limit as if all of them applied. */
function validateChangeChecks({ checks_on_change: rules = [] }: Environment, always: Commands): void {
  const all = [...always];
  for (const { paths, command } of rules) {
    if (!validPaths(paths)) {
      throw new Error('checks_on_change の paths にはファイルまたはディレクトリの相対パスを指定してください');
    }
    if (includes(all, command)) {
      throw new Error(
        'checks_on_change の検証が重複しています。同じ検証の対象は一つの paths にまとめてください',
      );
    }
    all.push(command);
  }
  if (rules.length > 0) validateChecks(all);
}

function validPaths(paths: readonly string[]): boolean {
  try {
    validateSourcePaths(paths);
  } catch {
    return false;
  }
  // Paths are compared literally, so a wildcard would never match anything.
  return !paths.some((path) => /[*?]/.test(path));
}

/** The checks of a project hold in every environment that it can select. */
export function validateProjectEnvironments(project: Project, environments: Config['environments']): void {
  const { checks, contexts = [], environments: names = [], source, source_paths: sources } = project;
  if (source === 'notes') {
    if (names.length > 0) throw new Error('資料のみの対象には作業環境を指定できません');
    return;
  }
  if (names.length === 0) {
    validateChecks(checks);
    return;
  }
  for (const [index, name] of names.entries()) {
    const environment = lookup(environments ?? {}, name);
    const context = environment?.context;
    const allowed = context === undefined || contexts.length === 0 || contexts.includes(context);
    if (environment === undefined || names.indexOf(name) !== index || !allowed) {
      throw new Error(`作業環境 ${name} の登録、重複または利用できる規約を確認してください`);
    }
    if (environment.requires?.some((path) => !inSources(path, sources))) {
      throw new Error(`作業環境 ${name} の識別ファイルが対象外です`);
    }
    const combined = [...checks];
    for (const command of environment.checks ?? []) {
      if (!includes(combined, command)) combined.push(command);
    }
    validateChecks(combined);
    validateChangeChecks(environment, combined);
  }
}
