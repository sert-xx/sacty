import type { Config } from '@sacty/contracts/config';
import { withLinkBoundaries } from '@sacty/contracts/services';
import { digest } from '@sacty/contracts/digest';
import type {
  ServiceChoice,
  ServiceCommand,
  ServiceGrant,
  ServiceInstruction,
  LinkedDocument,
} from '@sacty/contracts/services';
import { exact, oneOf, text } from './job/shape.js';
import { flag, list } from './policy/shape.js';

export const isGrant = exact<ServiceGrant>({ name: text, binding: text, write: flag }, {});
export const isServiceCommand = exact<ServiceCommand>(
  {
    service: text,
    action: oneOf('create_child', 'append_page', 'replace_text', 'comment'),
    target: text,
    instruction: text,
    title: text,
    before: text,
    text,
  },
  {},
);
const isDocument = exact<LinkedDocument>(
  { service: text, id: text, url: text, title: text, body: text, version: text },
  {},
);
export const isServiceInstruction = exact<ServiceInstruction>(
  {
    name: text,
    provider: oneOf('confluence', 'jira'),
    write: flag,
    documents: list(isDocument),
  },
  {},
);

export function serviceChoices(config: Config): ServiceChoice[] {
  const result: ServiceChoice[] = [];
  for (const provider of ['jira', 'confluence'] as const) {
    for (const [name, site] of Object.entries<
      import('@sacty/contracts/automation').JiraSite | import('@sacty/contracts/services').ConfluenceSite
    >(config[provider] ?? {})) {
      for (const project of new Set(site.projects)) {
        if (!Object.hasOwn(config.registrations ?? {}, project) && !Object.hasOwn(config.projects, project))
          continue;
        if (Object.hasOwn(config.registration_faults ?? {}, project)) continue;
        const binding = digest([project, config.registrations?.[project] ?? null, provider, name, site]);
        result.push({
          provider,
          name,
          project,
          binding,
          url: site.url,
          writable: site.link_write === true,
          ...('spaces' in site && site.spaces ? { spaces: site.spaces } : {}),
        });
      }
    }
  }
  return result;
}

/** Called on both sides of the runtime boundary. A grant alone never directs a write. */
export function checkCommands(
  commands: ServiceCommand[],
  services: ServiceInstruction[] | undefined,
  request: string,
) {
  const seen = new Set<string>();
  for (const c of commands) {
    const service = services?.find((s) => s.name === c.service);
    const ticket = c.action === 'comment';
    const identity = JSON.stringify([c.service, c.target, c.action === 'create_child' ? c.title.trim() : '']);
    if (
      !service?.write ||
      seen.has(identity) ||
      (service.provider === 'jira') !== ticket ||
      !(ticket ? /^[A-Z][A-Z0-9_]*-[1-9]\d*$/ : /^[1-9]\d*$/).test(c.target) ||
      !/\p{L}/u.test(withLinkBoundaries(c.instruction).replace(/https?:\/\/\S+/giu, '')) ||
      !request.includes(c.instruction) ||
      !c.text.trim() ||
      c.text.length > 16000 ||
      c.before.length > 16000 ||
      c.title.length > 200 ||
      (c.action === 'create_child') !== !!c.title.trim() ||
      (c.action === 'replace_text') !== !!c.before.trim() ||
      /[\p{Cc}\p{Bidi_Control}]/u.test((c.text + c.before).replace(/[\t\n\r]/g, '')) ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(c.title)
    )
      throw new Error('外部サービスの接続、更新許可、元の指示と操作内容を確認してください');
    seen.add(identity);
  }
}
