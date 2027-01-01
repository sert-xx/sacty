import type { Config } from '@sacty/contracts/config';
import { resolveEnvironment } from '@sacty/domain/project';

/** The images that tasks can use on one backend, apart from that of the backend itself. */
export function registeredImages(config: Config, backend: string): string[] {
  return Object.keys(config.environments ?? {}).flatMap(
    (name) => resolveEnvironment(config, name, backend).environment?.image ?? [],
  );
}
