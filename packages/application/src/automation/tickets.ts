import { digest } from '@sacty/contracts/digest';
import type { Creator, Task } from '@sacty/contracts/task';
import type {
  JiraSite,
  Rule,
  PendingChoice,
  TicketChoice,
  TicketRequest,
  TicketResult,
} from '@sacty/contracts/automation';
import { criteriaProblem } from '@sacty/domain/policy/brief';
import { ticketRequest } from '@sacty/domain/automation/inputs';
import { lookup } from '@sacty/domain/policy/shape';
import { ApplicationError, callPort, checkInput } from '../errors.js';
import { identified } from '../person.js';
import { isRegistered, previewProject } from '../projects.js';
import type { Dependencies } from '../service.js';
import { observe } from './drift.js';
import { book, putIndexed, updateIndex } from './registry.js';
import { accept, destination, latest, sameTarget, successor } from './requests.js';

/** Retain the source link and the acceptance text in the request even if it cannot be a short checklist. */
function intakeText(ticket: PendingChoice['ticket']) {
  const raw = ticket.title.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ').trim();
  const title = [...raw].length > 180 ? [...raw].slice(0, 179).join('') + '…' : raw;
  const body = ticket.request.trim();
  const criteria = criteriaProblem(ticket.criteria) ? undefined : ticket.criteria;
  const long = [...body].length > 16000;
  const request = long
    ? [...body].slice(0, 15880).join('') +
      '\n\n［一部省略。元のチケットで残りの条件とコメントを確認してください］'
    : body;
  return {
    title,
    request,
    criteria,
    shortened: long || title !== raw || (!criteria && ticket.criteria.length > 0) || undefined,
  };
}

export function siteId(site: JiraSite) {
  return digest(site.url);
}
export async function siteFor(
  deps: Dependencies,
  input: { site: string; project: string; report?: boolean },
  signal?: AbortSignal,
) {
  const { config } = await deps.settings(signal);
  const site = lookup(config.jira ?? {}, input.site);
  if (
    !site ||
    !site.projects.includes(input.project) ||
    (input.report && !site.report) ||
    !deps.jira ||
    (!lookup(config.projects, input.project) && !isRegistered(config, input.project))
  )
    throw new ApplicationError('scope', 'Jira の接続、利用プロジェクト、結果通知の許可を確認してください');
  return { site, api: deps.jira, config };
}
function locator(site: JiraSite, ticket: string) {
  const base = site.url + '/browse/';
  const key = ticket.startsWith(base) ? ticket.slice(base.length) : ticket;
  if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key))
    throw new ApplicationError('invalid', '指定した接続の Jira キーまたはチケット URL を指定してください');
  return key;
}
function choice(receipt: string, { ticket, targets }: PendingChoice): TicketChoice {
  const { url, key, title } = ticket;
  return { url, key, title, receipt, targets };
}
export async function choices(deps: Dependencies, signal?: AbortSignal) {
  const entries = [];
  const db = book(deps);
  const ids = (await db.read('index', 'choice'))?.body.ids ?? [];
  const { config } = await deps.settings(signal);
  for (const id of ids) {
    const pending = await db.read('choice', id);
    if (!pending) continue;
    const { input, endpoint } = pending.body;
    const site = lookup(config.jira ?? {}, input.site);
    if (!site || endpoint !== siteId(site) || !site.projects.includes(input.project)) continue;
    entries.push({
      ...choice(id + ':' + pending.revision, pending.body),
      site: input.site,
      project: input.project,
    });
  }
  return entries;
}
export type GroupImport = (source: {
  key: string;
  creator: Creator;
  text: ReturnType<typeof intakeText>;
  origin: import('@sacty/contracts/automation').Origin;
  backend?: string;
}) => Promise<Task>;

export async function importTicket(
  deps: Dependencies,
  value: TicketRequest,
  by: Creator,
  signal?: AbortSignal,
  automatic?: { rule: string; id: string; actor: string; endpoint: string; updated: number; active: Rule },
  group?: GroupImport,
  choiceOptions?: { environment?: string; preview?: string },
): Promise<TicketResult> {
  const input = checkInput(() => ticketRequest(value));
  const db = book(deps);
  const [receipt, version] = input.receipt?.split(':') ?? [];
  const selected = receipt ? await db.read('choice', receipt) : undefined;
  const pending =
    selected && String(selected.revision) === version && input.receipt === receipt + ':' + version
      ? selected.body
      : undefined;
  if (
    input.receipt &&
    (!pending ||
      !input.target ||
      !pending.targets.includes(input.target) ||
      pending.input.site !== input.site ||
      pending.input.project !== input.project)
  )
    throw new ApplicationError('conflict', '対象の選択をやり直してください');
  const request = pending ? { ...pending.input, target: input.target } : input;
  const { site, api, config } = await siteFor(deps, request, signal);
  const endpoint = siteId(site);
  if ((automatic && automatic.endpoint !== endpoint) || (pending && pending.endpoint !== endpoint))
    throw new ApplicationError('scope', 'Jira の接続が変わりました');
  const lookupId = pending?.ticket.id ?? automatic?.id ?? locator(site, input.ticket);
  const ticket = await callPort(() => api.read(site, lookupId, signal), signal);
  if (
    automatic &&
    (ticket.id !== automatic.id || ticket.author !== automatic.actor || ticket.updated !== automatic.updated)
  )
    throw new ApplicationError('scope', '照合中に報告者またはチケットが変更されました');
  if (
    pending &&
    (ticket.id !== pending.ticket.id ||
      ticket.author !== pending.ticket.author ||
      ticket.request !== pending.ticket.request ||
      digest(ticket.criteria ?? []) !== digest(pending.ticket.criteria ?? []) ||
      ticket.title !== pending.ticket.title)
  )
    throw new ApplicationError(
      'conflict',
      '対象を選択中にチケットが更新されました。現在の内容からもう一度取り込んでください',
    );
  const base = 'jira/' + endpoint + '/' + ticket.id;
  const choiceKey = digest([base, input.project, request.retry ?? '']);
  const text = intakeText(ticket);
  const previous = await latest(deps, base);
  if (previous && previous.id !== request.retry) {
    sameTarget(previous, request);
    await observe(deps, previous, text.title, text.request);
    await updateIndex(db, 'choice', choiceKey, false);
    return { task: previous };
  }
  if (
    request.retry &&
    (!previous ||
      previous.state !== 'canceled' ||
      previous.action_at !== undefined ||
      previous.published_url ||
      previous.pr_previous)
  )
    throw new ApplicationError('conflict', '元の依頼の公開結果を先に確認してください');
  const key = successor(base, request.retry);
  const source = {
    site: request.site,
    endpoint,
    id: ticket.id,
    key: ticket.key,
    url: ticket.url,
    author: ticket.author,
    updated: ticket.updated,
    report: request.report,
  };
  const rule = pending?.rule ?? automatic?.rule;
  let target = request.target;
  let mode: 'plan' | 'ask' = 'plan';
  if (isRegistered(config, input.project)) {
    if (!deps.projects) throw new ApplicationError('settings');
    const { preview } = await previewProject({ projects: deps.projects }, config, input.project, signal);
    const candidates = Object.keys(preview.definition.targets).filter(
      (name) => !preview.faults?.[name] && !preview.read_only?.[name],
    );
    if (!target && candidates.length > 1) {
      const wait = { input: request, endpoint, ticket, by: identified(by), targets: candidates, rule };
      const current = await putIndexed(db, 'choice', choiceKey, wait);
      return { choice: choice(choiceKey + ':' + current.revision, current.body) };
    }
    if (target && !candidates.includes(target))
      throw new ApplicationError('scope', '登録された変更対象を選択してください');
    target ??= candidates[0];
    if (!target) mode = 'ask';
  } else if (lookup(config.projects, input.project)?.source === 'notes') mode = 'ask';
  if (source.report) await updateIndex(db, 'reports', key, true);
  const task = group
    ? await group({
        key,
        creator: pending?.by ?? by,
        text,
        backend: request.backend,
        origin: { kind: 'jira', ticket: source, rule, actor: ticket.author, shortened: text.shortened },
      })
    : await accept(
        deps,
        key,
        {
          ...destination(request),
          ...choiceOptions,
          target,
          mode,
          title: text.title,
          request: text.request,
          criteria: text.criteria,
        },
        { kind: 'jira', ticket: source, rule, actor: ticket.author, shortened: text.shortened },
        pending?.by ?? by,
        signal,
        undefined,
        automatic?.active,
      );
  await updateIndex(db, 'choice', choiceKey, false);
  return { task };
}

export async function refreshTicket(deps: Dependencies, task: Task, signal?: AbortSignal) {
  const source = task.origin?.ticket;
  if (!source) throw new ApplicationError('invalid');
  const { api, site } = await siteFor(deps, { ...source, project: task.input.project }, signal);
  if (siteId(site) !== source.endpoint)
    throw new ApplicationError('scope', '元の接続先に戻してから確認してください');
  const ticket = await callPort(() => api.read(site, source.id, signal), signal);
  if (ticket.id !== source.id) throw new ApplicationError('scope');
  const text = intakeText(ticket);
  await observe(deps, task, text.title, text.request);
  return { site, api };
}
