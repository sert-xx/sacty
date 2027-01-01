import type { Environment, Material } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type { Option } from '@sacty/contracts/job';
import type { Pinned } from '@sacty/contracts/task';

import { validateSourcePaths } from '../job/paths.js';
import { lookup } from '../policy/shape.js';
import { applyEnvironment } from './environment.js';

/** Either an option for the choice or the reasons why the environment does not fit. */
export type EnvironmentMatch = { option: Option; missing?: never } | { option?: never; missing: string[] };

/**
 * Applies the rules of a context to a registered environment. They can narrow
 * or explain it, but never supply an image or a command. The material is that
 * of the implementation. `missingFiles` returns the files the project lacks.
 */
export function matchEnvironment(
  name: string,
  environment: Environment,
  context: string,
  material: Material | undefined,
  missingFiles: (files: readonly string[]) => string[],
): EnvironmentMatch {
  const rule = lookup(material?.profiles ?? {}, name);
  const named = material?.references?.environments ?? [];
  const missing = [...missingFiles(rule?.requires ?? [])];
  if (named.length > 0 && !named.includes(name)) missing.push(`規約 ${context} の環境指定と不一致`);
  if (missing.length > 0) return { missing };

  const files = [...new Set([...(environment.requires ?? []), ...(rule?.requires ?? [])])];
  try {
    if (files.length > 0) validateSourcePaths(files);
  } catch (error) {
    throw new Error(`作業環境 ${name} と規約 ${context} の requires を確認してください`, { cause: error });
  }
  const purpose = rule?.description ?? environment.description;
  return {
    option: {
      name,
      context,
      ...(purpose !== undefined && { purpose }),
      ...(files.length > 0 && { confirmed_files: files }),
      ...(environment.tools !== undefined && { tools: environment.tools }),
    },
  };
}

/**
 * The settings after a choice, taken only from what was fixed at intake.
 * Undefined if the name was not offered, which is worth another attempt. It
 * throws if the stored selection contradicts itself.
 */
export function chooseEnvironment(
  pinned: Pinned,
  name: string,
): { option: Option; pinned: Pinned } | undefined {
  const { selection, ...settings } = pinned;
  if (selection === undefined) throw new Error('選択できる作業環境の記録がありません');
  const option = selection.choices.find((choice) => choice.name === name);
  if (option === undefined) return undefined;
  const environment = lookup(selection.profiles, name);
  const context = lookup(selection.contexts, option.context);
  if (environment === undefined || context === undefined || context.digest !== digest(context.stages)) {
    throw new Error('作業環境の候補の記録が一致しません');
  }
  return {
    option,
    pinned: {
      ...settings,
      environment,
      context: context.stages,
      versions: context.versions,
      project: applyEnvironment({ ...settings.project, checks: selection.checks }, environment),
      backend: { ...settings.backend, image: environment.image },
    },
  };
}
