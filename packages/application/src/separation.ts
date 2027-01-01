import type { Pinned, Task, Version } from '@sacty/contracts/task';
import { definitionEdits, registeredOnGitHub } from '@sacty/domain/project';
import { deltaPaths } from '@sacty/domain/worktree';

import { ApplicationError } from './errors.js';
import type { Settings } from './ports.js';

/**
 * Why a change may not become the result of a task: it would also change the
 * settings of a registered project. The text helps before and after a version exists.
 */
export function mixedSettings(
  { delta }: Pick<Version, 'delta'>,
  task: Task,
  pinned: Pinned,
  settings: Settings,
): string | undefined {
  const files = definitionEdits(deltaPaths(delta), task, pinned, settings);
  if (files.length === 0) return undefined;
  return `${files.join(' と ')} は登録したプロジェクトの設定なので、通常の依頼では変更できません。このファイルを元の内容のままにする修正を依頼してください。設定の変更は、プロジェクトの設定変更として別に提案してください。`;
}

/**
 * Call it with the settings in force before a version is accepted or published.
 * A repository can have been registered after the version was made.
 */
export function requireSeparate(version: Version, task: Task, pinned: Pinned, settings: Settings): void {
  const reason = mixedSettings(version, task, pinned, settings);
  if (reason !== undefined) throw new ApplicationError('scope', reason);
}

/**
 * The repositories on GitHub that must not receive this version as a new draft,
 * under any name. None for a change that leaves the settings of projects alone.
 */
export function reservedRepositories(
  version: Version,
  task: Task,
  pinned: Pinned,
  settings: Settings,
): string[] {
  const { github = '' } = task;
  const names = registeredOnGitHub(deltaPaths(version.delta), settings);
  const mixed = github !== '' && mixedSettings(version, task, pinned, settings) !== undefined;
  return mixed ? [...new Set([github.toLowerCase(), ...names])] : names;
}
