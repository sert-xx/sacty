import type { EnvironmentRule } from '@sacty/contracts/config';
import { short } from '@sacty/domain/policy';
import { validateSourcePaths } from '@sacty/system/worktree/paths';

/**
 * Adds what a layer says about the environments. A later description replaces
 * an earlier one, but a required file is never dropped.
 */
export function mergeProfiles(
  profiles: Map<string, EnvironmentRule>,
  added: Readonly<Record<string, EnvironmentRule>>,
): void {
  for (const [name, { description, recipe, requires = [] }] of Object.entries(added)) {
    const merged: EnvironmentRule = { ...profiles.get(name) };
    if (description !== undefined) {
      if (!short(description, 300)) {
        throw new Error(`作業環境 ${name} の description は300文字以内の1行にしてください`);
      }
      merged.description = description;
    }
    if (recipe !== undefined) merged.recipe = recipe;
    const files = [...new Set([...(merged.requires ?? []), ...requires])];
    if (files.length > 0) merged.requires = checkFiles(name, files);
    profiles.set(name, merged);
  }
}

function checkFiles(name: string, files: string[]): string[] {
  try {
    validateSourcePaths(files);
    return files;
  } catch {
    throw new Error(`作業環境 ${name} の requires には、安全な相対パスを64件以内で指定してください`);
  }
}
