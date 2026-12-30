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

/** Checks an environment together with the settings that it refers to. */
export function validateEnvironment(
  environment: Environment,
  { backends, contexts }: Pick<Config, 'backends' | 'contexts'>,
): void {
  const { checks = [], context, description, requires, tools = {} } = environment;
  if (description !== undefined && !short(description, 300)) {
    throw new Error('description に用途を300文字以内の1行で指定してください');
  }
  validateImages(environment, backends);
  for (const [name, version] of Object.entries(tools)) {
    if (version !== '' && !short(version, 100)) {
      throw new Error(`tools.${name} には版を100文字以内の1行で指定してください`);
    }
  }
  if (checks.length > 0) validateChecks(checks);
  validateChangeChecks(environment, checks);
  validateSelectableChecks(environment);
  if (context !== undefined && lookup(contexts ?? {}, context) === undefined) {
    throw new Error('context に登録済みの規約を指定してください');
  }
  try {
    validateSourcePaths(requires);
  } catch (error) {
    throw new Error('requires に識別ファイルの相対パスを指定してください', { cause: error });
  }
}

/** Whether an image suits its backend only matters once a request selects both. */
function validateImages({ image, images = {} }: Environment, backends: Config['backends'] = {}): void {
  const others = Object.entries(images);
  if (image === '' && others.length === 0) {
    throw new Error('image か、実行先の名前ごとの images に、構築済みのイメージを指定してください');
  }
  if (image !== '' && !validImage(image)) throw new Error('image のイメージ名が不正です');
  for (const [name, other] of others) {
    if (lookup(backends, name) === undefined) {
      throw new Error(`images.${name} は未登録の実行先です。backends の名前を指定してください`);
    }
    if (!validImage(other)) throw new Error(`images.${name} のイメージ名が不正です`);
  }
}

/**
 * Any number can be offered, because the limit only holds for those that run. A
 * check that runs anyway must not look like one that a project can leave out.
 */
function validateSelectableChecks(environment: Environment): void {
  const { checks = [], checks_on_change: rules = [], selectable_checks: offered = [] } = environment;
  const known = [...checks, ...rules.map(({ command }) => command)];
  for (const command of offered) {
    validateChecks([command]);
    if (includes(known, command)) {
      throw new Error(
        'selectable_checks の検証が重複しています。必ず実行する検証は checks、変更箇所で決まる検証は checks_on_change だけに指定してください',
      );
    }
    known.push(command);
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
