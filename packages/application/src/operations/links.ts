import type { Config } from '@sacty/contracts/config';
import type { ServiceGrant, ServiceWork, ServiceLink, ServiceEffect } from '@sacty/contracts/services';
import { linkedDocuments } from '@sacty/contracts/services';
import type { Input, Task } from '@sacty/contracts/task';
import { serviceChoices, checkCommands } from '@sacty/domain/services';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { confirmWithoutAgents } from '../permission.js';
import { unconfirmedWrite } from '../ports/pages.js';

type Ports = Pick<Dependencies, 'wiki' | 'jira'>;

function resolve(config: Config, { project, request, mode }: Input, grants: ServiceGrant[]) {
  const found = linkedDocuments(request, serviceChoices(config), project);
  const allowed = found.filter((link) =>
    grants.some(
      (g) =>
        g.name === link.choice.name &&
        g.binding === link.choice.binding &&
        (!g.write || (link.choice.writable && mode === 'ask')),
    ),
  );
  if (
    !['ask', 'plan', 'page', 'research', 'epic', 'research-epic'].includes(mode) ||
    !grants.length ||
    new Set(allowed.map((l) => l.choice.name)).size !== grants.length
  )
    throw new ApplicationError(
      'conflict',
      '外部サービスの登録や更新許可が変わりました。依頼内容を確認してください',
    );
  return allowed;
}

async function read(deps: Ports, config: Config, { choice, id, url }: ServiceLink, signal?: AbortSignal) {
  const service = choice.name;
  if (choice.provider === 'jira') {
    const site = config.jira?.[service];
    if (!site || !deps.jira) throw new ApplicationError('settings');
    const ticket = await deps.jira.read(site, id, signal);
    if (ticket.key !== id) throw new ApplicationError('conflict');
    return { id, url, service, title: ticket.title, body: ticket.request, version: String(ticket.updated) };
  }
  const site = config.confluence?.[service];
  if (!site || !deps.wiki) throw new ApplicationError('settings');
  return { id, url, service, ...(await deps.wiki.read(site, id, signal)) };
}

/** Only a person's manual submission opts into reading registered sources. References within them are inert. */
export async function captureServices(
  deps: Ports,
  config: Config,
  input: Input,
  grants: ServiceGrant[],
  signal?: AbortSignal,
): Promise<ServiceWork> {
  const links = resolve(config, input, grants);
  const sources: ServiceWork['sources'] = [];
  let remaining = 96000;
  for (const grant of grants) {
    const selected = links.filter((l) => l.choice.name === grant.name);
    const documents = [];
    for (const link of selected) {
      let doc;
      try {
        doc = await read(deps, config, link, signal);
      } catch {
        signal?.throwIfAborted();
        throw new ApplicationError(
          'external',
          '外部サービスの資料を読み取れません。URL と読み取り権限を確認してください',
        );
      }
      remaining -= Buffer.byteLength(JSON.stringify(doc));
      if (remaining < 0)
        throw new ApplicationError('invalid', '外部資料が大きすぎます。リンクを絞ってください');
      documents.push(doc);
    }
    sources.push({ name: grant.name, provider: selected[0].choice.provider, write: grant.write, documents });
  }
  return { grants, sources };
}
export function currentServices(config: Config, task: Task) {
  if (task.service_work) resolve(config, task.input, task.service_work.grants);
}

type Driver = Ports & Pick<Dependencies, 'tasks' | 'settings'>;
async function send(deps: Driver, config: Config, task: Task, effect: ServiceEffect, signal?: AbortSignal) {
  const work = task.service_work;
  if (!work) throw new ApplicationError('scope');
  const c = effect.command;
  const record = work.sources.find((s) => s.name === c.service);
  const grant = work.grants.find((s) => s.name === c.service);
  if (
    !record ||
    !grant?.write ||
    !record.write ||
    task.origin ||
    task.member ||
    task.input.issue ||
    task.audit_of ||
    task.external_review
  )
    throw new ApplicationError('scope');
  checkCommands([c], work.sources, task.input.request);
  const previous = record.documents.find((d) => d.id === c.target);
  if (c.action === 'comment') {
    const site = config.jira?.[c.service];
    if (!deps.jira || !site?.link_write || (site.spaces && !site.spaces.includes(c.target.split('-')[0])))
      throw new ApplicationError('scope');
    const ticket = await deps.jira.read(site, c.target, signal);
    if (ticket.key !== c.target || (previous && String(ticket.updated) !== previous.version))
      throw new ApplicationError('conflict');
    await deps.jira.post(site, ticket.id, c.text, signal);
    return site.url + '/browse/' + ticket.key;
  }
  const site = config.confluence?.[c.service];
  if (!deps.wiki || !site?.link_write) throw new ApplicationError('scope');
  return deps.wiki.apply(site, c, previous?.version, signal);
}

/** The store owns each claim. A crash after the claim leaves an unknown outcome, never an automatic second send. */
export async function applyLinkedEffect(
  deps: Driver,
  stored: StoredTask,
  signal?: AbortSignal,
): Promise<'stored'> {
  const next = structuredClone(stored.task);
  const effect = next.service_work?.effects?.find((e) => e.status !== 'applied');
  if (!effect) throw new ApplicationError('snapshot');
  const save = async (kind: string, detail: string) =>
    deps.tasks.save(stored, next, { event: { kind, detail } });
  if (effect.status === 'ready') {
    effect.status = 'sending';
    stored = await save('service_sending', '外部サービスへの操作を記録しました');
    next.revision = stored.task.revision;
    next.updated = stored.task.updated;
    try {
      const { config } = await confirmWithoutAgents(
        deps,
        stored.task,
        await deps.tasks.pinned(stored.task),
        signal,
      );
      currentServices(config, stored.task);
      signal?.throwIfAborted();
      effect.url = await send(deps, config, stored.task, effect, signal);
      effect.status = 'applied';
    } catch (error) {
      effect.status =
        error instanceof ApplicationError ||
        !unconfirmedWrite(error) ||
        (error instanceof Error && 'code' in error && error.code === 'refused')
          ? 'refused'
          : 'unknown';
    }
  } else if (effect.status === 'sending') effect.status = 'unknown';
  if (effect.status === 'applied') {
    if (next.service_work?.effects?.every((e) => e.status === 'applied')) next.state = 'delivered';
    await save('service_applied', effect.command.service + ' への反映を確認しました');
  } else {
    next.state = 'blocked';
    next.problem = {
      code: 'service_' + effect.status,
      message:
        effect.status === 'unknown'
          ? '外部サービスへの反映を確認できません。再送せず、連携先で確認してください。'
          : '外部サービスの変更を停止しました。登録、権限と対象の版を確認してください。',
    };
    await save(next.problem.code, next.problem.message);
  }
  return 'stored';
}
