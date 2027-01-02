import type { Secrets } from '@sacty/config/secrets';
import type { Config } from '@sacty/contracts/config';
import type { ApiRoute, ApiSession, ApiSite } from '@sacty/contracts/services';
import type { Request } from '@sacty/contracts/job';
import { validateServices } from '@sacty/domain/services';
import { ServiceSetupError } from '@sacty/contracts/backend';
import { encodeMessage } from './protocol.js';

export interface Connections {
  sites: NonNullable<Config['services']>;
  secrets: Secrets;
}
export function withProxy(setup?: Connections) {
  return Object.values(setup?.sites ?? {}).some((s) => s.route === 'standard');
}

async function authorize(site: ApiSite, secrets: Secrets) {
  if (!site.token) return {};
  let token: string;
  try {
    token = await secrets(site.token);
  } catch {
    // Resolution errors may include credential details. No worker request was sent.
    throw new ServiceSetupError();
  }
  if (!token || /[\r\n]/.test(token)) throw new ServiceSetupError();
  const authorization = site.email
    ? 'Basic ' + Buffer.from(site.email + ':' + token).toString('base64')
    : 'Bearer ' + token;
  return { authorization };
}

/** Only the execution host resolves references. No request can supply a destination or credential. */
export async function prepareServices(
  request: Request,
  setup: Connections | undefined,
  install: (target: 'worker' | 'api-proxy', data: Buffer) => Promise<void>,
) {
  const grants = request.input.services;
  if (!grants) return;
  if (!setup || request.stage !== 'respond') throw new ServiceSetupError();
  validateServices(grants, true);
  const worker: ApiRoute[] = [],
    proxy: ApiRoute[] = [];
  for (const grant of grants) {
    const site = Object.hasOwn(setup.sites, grant.name) ? setup.sites[grant.name] : undefined;
    if (!site || !site.projects.includes(grant.project) || site.url !== grant.url)
      throw new ServiceSetupError();
    const entry = { ...grant, route: site.route };
    if (site.route === 'standard') {
      proxy.push({ ...entry, ...(await authorize(site, setup.secrets)) });
      worker.push(entry);
    } else if (site.route === 'external') {
      if (!site.proxy) throw new ServiceSetupError();
      worker.push({ ...entry, proxy: site.proxy });
    } else worker.push({ ...entry, ...(await authorize(site, setup.secrets)) });
  }
  const expires = Date.now() + request.timeout_seconds * 1000;
  const packet = (connections: ApiRoute[]) =>
    encodeMessage({ id: request.id, expires, connections } satisfies ApiSession);
  if (proxy.length) await install('api-proxy', packet(proxy));
  await install('worker', packet(worker));
}
