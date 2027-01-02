/** A site for linked Confluence Cloud pages. Kept on the controller. */
export interface ConfluenceSite {
  url: string;
  projects: string[];
  email?: string;
  token?: string;
  /** Alternative local credential injector speaking the upstream API. */
  proxy?: string;
  link_write?: boolean;
}

/** Only public browser addresses and opaque bindings cross the console boundary. */
export interface ServiceChoice {
  project: string;
  name: string;
  provider: 'jira' | 'confluence';
  url: string;
  binding: string;
  writable: boolean;
  spaces?: string[];
}
export interface ServiceGrant {
  name: string;
  binding: string;
  write: boolean;
}
export interface LinkedDocument {
  service: string;
  id: string;
  url: string;
  title: string;
  body: string;
  version: string;
}
export interface ServiceInstruction {
  name: string;
  provider: ServiceChoice['provider'];
  write: boolean;
  documents: LinkedDocument[];
}
export interface ServiceCommand {
  service: string;
  action: 'create_child' | 'append_page' | 'replace_text' | 'comment';
  target: string;
  /** Literal words of the requester authorizing this operation. */
  instruction: string;
  title: string;
  before: string;
  text: string;
}
export interface ServiceEffect {
  command: ServiceCommand;
  status: 'ready' | 'sending' | 'applied' | 'unknown' | 'refused';
  url?: string;
}
export interface ServiceWork {
  grants: ServiceGrant[];
  sources: ServiceInstruction[];
  effects?: ServiceEffect[];
  closed?: boolean;
}
export interface ServiceLink {
  choice: ServiceChoice;
  id: string;
  url: string;
}

/** No network. Only known browser paths supply IDs; never use the pasted URL as an API endpoint. */
export function resolveServiceLink(
  raw: string,
  choices: readonly ServiceChoice[],
  project: string,
): ServiceLink | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.username || url.password || !/^https?:\/\//i.test(raw) || raw.includes('\\')) return;
  const found: ServiceLink[] = [];
  for (const choice of choices) {
    if (choice.project !== project) continue;
    const base = new URL(choice.url);
    if (base.origin !== url.origin) continue;
    const prefix = base.pathname.replace(/\/+$/, '');
    if (!url.pathname.startsWith(prefix + '/')) continue;
    const path = url.pathname.slice(prefix.length);
    if (choice.provider === 'jira') {
      const id = /^\/browse\/([A-Z][A-Z0-9_]*-[1-9]\d*)\/?$/i.exec(path)?.[1]?.toUpperCase();
      if (id && (!choice.spaces || choice.spaces.includes(id.split('-')[0])))
        found.push({ choice, id, url: choice.url + '/browse/' + id });
    } else if (choice.provider === 'confluence') {
      const ids = url.searchParams.getAll('pageId');
      const id =
        path === '/wiki/pages/viewpage.action' && ids.length === 1
          ? ids[0]
          : /^\/wiki\/(?:spaces\/[^/]+\/)?pages\/([1-9]\d*)(?:\/[^/]*)?\/?$/.exec(path)?.[1];
      if (id && /^[1-9]\d*$/.test(id))
        found.push({ choice, id, url: choice.url + '/wiki/pages/viewpage.action?pageId=' + id });
    }
  }
  return found.length === 1 ? found[0] : undefined;
}

/** Japanese requests often attach a particle directly to an issue, page or PR number. */
export function withLinkBoundaries(body: string) {
  return body.replace(
    /(\/(?:browse\/[A-Z][A-Z0-9_]*-\d+|(?:pages|pull)\/\d+)|[?&]pageId=\d+)(?=\p{Script=Hiragana})/giu,
    '$1 ',
  );
}
export function browserLinks(body: string): string[] {
  return (withLinkBoundaries(body).match(/https?:\/\/[^\s<>"'「」『』【】、。！？（）]+/gi) ?? []).map((x) =>
    x.replace(/[.,;:)\]]+$/, ''),
  );
}
export function linkedDocuments(body: string, choices: readonly ServiceChoice[], project: string) {
  const found = new Map<string, ServiceLink>();
  for (const raw of browserLinks(body)) {
    const link = resolveServiceLink(raw, choices, project);
    if (link) found.set(link.choice.name + '/' + link.id, link);
  }
  return [...found.values()];
}
