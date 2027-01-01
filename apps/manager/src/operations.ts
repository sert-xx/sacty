import { readRegistry } from '@sacty/config/registry';
import { systemSecret } from '@sacty/config/secrets';
import type { Backend, Config } from '@sacty/contracts/config';
import { locate } from '@sacty/domain/operations';
import { NotDispatched } from '@sacty/contracts/operations';
import { localOperation } from '@sacty/execution/operations';
import { validCall } from '@sacty/integrations/operations/invoke';
import type { ManagerOptions } from './service.js';

/** The caller cannot choose an image, a URL, a credential or a different registration. */
export async function openOperations(
  config: Config,
  name: string,
  target: Backend,
  env: NodeJS.ProcessEnv,
): Promise<ManagerOptions['operate']> {
  const entries = Object.values(config.operations ?? {}).filter((item) => item.backend === name);
  if (!entries.length) return;
  let current = config;
  if (entries.some((item) => item.project_url)) {
    const { SACTY_CONFIG = '', SACTY_PROJECTS_JSON = '' } = env;
    const registry = await readRegistry({
      env: { SACTY_CONFIG, SACTY_PROJECTS_JSON },
      settingsProjects: Object.keys(config.projects),
      state: '',
    });
    current = { ...config, registrations: registry.registrations, registration_faults: registry.faults };
  }
  return async (call, signal, connected) => {
    const location = locate(current, call.connection);
    if (
      !location ||
      location.registration.backend !== name ||
      (call.action === 'replace' && (call.until <= Date.now() || call.until > Date.now() + 240000)) ||
      !validCall({ registration: location.registration, call, ...(location.page && { target: location.page }) })
    )
      throw new NotDispatched();
    const launch = localOperation(systemSecret, undefined, connected);
    return (await launch({ ...location, backend: target }, call, signal)) as Record<string, string>;
  };
}
