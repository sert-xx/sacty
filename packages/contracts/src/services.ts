/** Operator settings. Only the execution host resolves credentials. */
export interface ApiSite {
  url: string;
  projects: string[];
  route: 'standard' | 'external' | 'disabled';
  /** An external loopback endpoint for this connection, including its fixed prefix. */
  proxy?: string;
  token?: string;
  /** Basic auth if set, Bearer otherwise. */
  email?: string;
}
export interface ServiceChoice {
  project: string;
  name: string;
  url: string;
  binding: string;
}
export interface TicketSite {
  project: string;
  name: string;
  url: string;
  spaces?: string[];
}
export interface ServiceGrant {
  name: string;
  binding: string;
  write: boolean;
}
/** What an agent may see. Same for all routes. */
export interface ServiceInstruction {
  project: string;
  name: string;
  url: string;
  write: boolean;
}
export interface ServiceReceipt {
  name: string;
  method: string;
  /** HTTP status. Zero means that the final result could not be confirmed. */
  status: number;
}
export interface ServiceWork {
  grants: ServiceGrant[];
  /** Written before a write-capable attempt is submitted. Never renewed automatically. */
  attempt?: string;
  closed?: boolean;
  calls?: ServiceReceipt[];
}
/** Private to an execution environment. Never part of a task, job, or model prompt. */
export interface ApiRoute extends ServiceInstruction {
  route: ApiSite['route'];
  proxy?: string;
  authorization?: string;
}
export interface ApiSession {
  id: string;
  connections: ApiRoute[];
  expires: number;
}
export const apiPort = 14674;
export function browserLinks(body: string): string[] {
  // A Japanese particle can immediately follow a PR number or issue key.
  const text = body.replace(/(\/(?:browse\/[A-Z][A-Z0-9_]*-\d+|pull\/\d+))(?=\p{Script=Hiragana})/giu, '$1 ');
  return (text.match(/https?:\/\/[^\s<>"'「」『』【】、。！？（）]+/gi) ?? []).map((x) =>
    x.replace(/[.,;:)\]]+$/, ''),
  );
}
/** A link identifies a ticket for the form. It grants no API access. */
export function ticketLink(raw: string, choices: readonly TicketSite[], project: string) {
  if (!/^https?:\/\//i.test(raw) || raw.includes('\\') || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (url.username || url.password) return;
  const matches = [];
  for (const choice of choices) {
    if (choice.project !== project) continue;
    const base = new URL(choice.url);
    const prefix = base.pathname.replace(/\/+$/, '');
    if (base.origin !== url.origin || !url.pathname.startsWith(prefix + '/')) continue;
    const id = /^\/browse\/([A-Z][A-Z0-9_]*-[1-9]\d*)\/?$/i
      .exec(url.pathname.slice(prefix.length))?.[1]
      ?.toUpperCase();
    if (id && (!choice.spaces || choice.spaces.includes(id.split('-')[0])))
      matches.push({ choice, id, url: choice.url + '/browse/' + id });
  }
  if (!matches.length) return;
  const { id, url: canonical } = matches[0];
  return { id, url: canonical, names: matches.map((m) => m.choice.name) };
}
