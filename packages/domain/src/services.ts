import type { Config } from '@sacty/contracts/config';
import { namePattern } from '@sacty/contracts/config';
import { digest } from '@sacty/contracts/digest';
import type {
  ServiceChoice,
  ServiceGrant,
  ServiceInstruction,
  ServiceReceipt,
  TicketSite,
} from '@sacty/contracts/services';
import { exact, text } from './job/shape.js';
import { flag, integer } from './policy/shape.js';

export const isGrant = exact<ServiceGrant>({ name: text, binding: text, write: flag }, {});
export const isServiceInstruction = exact<ServiceInstruction>(
  { project: text, name: text, url: text, write: flag },
  {},
);
export const isServiceReceipt = exact<ServiceReceipt>({ name: text, method: text, status: integer }, {});
export const apiMethods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export function checkApiMethod(method: string, write: boolean) {
  if (!apiMethods.some((known) => known === method) || (method !== 'GET' && !write))
    throw new Error('この接続では指定された HTTP メソッドを使えません');
}

function configured(config: Config, project: string) {
  return (
    (Object.hasOwn(config.registrations ?? {}, project) || Object.hasOwn(config.projects, project)) &&
    !Object.hasOwn(config.registration_faults ?? {}, project)
  );
}
export function serviceChoices(config: Config): ServiceChoice[] {
  return Object.entries(config.services ?? {}).flatMap(([name, site]) =>
    [...new Set(site.projects)]
      .filter((project) => configured(config, project))
      .map((project) => ({
        project,
        name,
        url: site.url,
        binding: digest([project, config.registrations?.[project] ?? null, name, site]),
      })),
  );
}
export function ticketSites(config: Config): TicketSite[] {
  return Object.entries(config.jira ?? {}).flatMap(([name, site]) =>
    [...new Set(site.projects)]
      .filter((project) => configured(config, project))
      .map((project) => ({
        project,
        name,
        url: site.url,
        ...(site.spaces && { spaces: site.spaces }),
      })),
  );
}
export function validateServices(sites: ServiceInstruction[], write: boolean) {
  const project = sites[0]?.project;
  if (
    !project ||
    !namePattern.test(project) ||
    new Set(sites.map((s) => s.name)).size !== sites.length ||
    sites.some(
      (s) => s.project !== project || !namePattern.test(s.name) || !URL.canParse(s.url) || (!write && s.write),
    )
  )
    throw new Error('外部サービスの対象と権限を確認してください');
}
