import type { Config } from '@sacty/contracts/config';
import type { CatalogRecipient } from '@sacty/contracts/task';

import { lookup } from './policy/shape.js';
import { demoImage } from './project.js';

type Connected = Pick<Config, 'agents' | 'alternates' | 'providers' | 'backends' | 'environments'>;

/**
 * The AI connections that intake would fix for a new request, in the order to
 * try them. This only informs people. Whether one may really be used is decided
 * for each task by `permittedProviders` and `chooseProvider`.
 */
export function recipientsOf(config: Connected): CatalogRecipient[] {
  if (onlySimulated(config)) return [];
  const { agents, alternates = {}, providers } = config;
  const names = [agents, alternates].flatMap((roles) => Object.values(roles).map(({ provider }) => provider));
  return [...new Set(names)].flatMap((provider) => {
    const connection = lookup(providers, provider);
    return connection === undefined ? [] : [{ provider, auth: connection.auth.mode }];
  });
}

/** Whether no image could start a real CLI. An environment can replace the image of its backend. */
function onlySimulated({ backends = {}, environments = {} }: Connected): boolean {
  const images = [
    ...Object.values(backends).map(({ image }) => image),
    ...Object.values(environments)
      .flatMap(({ image, images: others = {} }) => [image, ...Object.values(others)])
      // An environment without an image for a backend cannot run there.
      .filter((image) => image !== ''),
  ];
  return images.length > 0 && images.every(demoImage);
}
