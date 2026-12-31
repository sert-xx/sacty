import { readRegistry } from '@sacty/config/registry';
import type { Registry } from '@sacty/config/registry';
import { systemSecret } from '@sacty/config/secrets';
import type { Config } from '@sacty/contracts/config';
import { createTargetCheck } from '@sacty/integrations/projects/publication';
import type { TargetCheck } from '@sacty/integrations/projects/publication';

/**
 * Reads the registrations that the operator has given to this process. Undefined
 * without any, or if they cannot be read. The projects of the settings still
 * permit what they did before.
 */
export async function openDefinitions(
  config: Config,
  env: NodeJS.ProcessEnv,
  warn: (line: string) => void,
): Promise<TargetCheck | undefined> {
  const { SACTY_CONFIG = '', SACTY_PROJECTS_JSON = '' } = env;
  if (SACTY_CONFIG === '' && SACTY_PROJECTS_JSON === '') return undefined;
  let registry: Registry;
  try {
    registry = await readRegistry({
      // Without HOME, so that the file of a person can never take their place.
      env: { SACTY_CONFIG, SACTY_PROJECTS_JSON },
      settingsProjects: Object.keys(config.projects),
      state: '',
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : '登録が不正です';
    warn(`登録したプロジェクトの作業対象には公開しません。${reason}`);
    return undefined;
  }
  const { faults, registrations } = registry;
  for (const [name, { message }] of Object.entries(faults)) warn(`${name}: ${message}`);
  // A manager serves whoever holds its token, so only the list of the operator permits anything.
  return createTargetCheck({ shared: true, secrets: systemSecret }, { ...config, registrations });
}
