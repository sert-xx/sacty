import type { Automation, Inbox } from '@sacty/contracts/automation';
import type { Dependencies } from '../service.js';
import { book, loadRule, view } from './registry.js';
import { rules } from './rules.js';
import { reader } from './external.js';
import { choices, importTicket } from './tickets.js';
import { notifyCompleted, report } from './report.js';
import { retryIssue } from './requests.js';

export function createAutomation(deps: Dependencies) {
  const { operations, sweep } = rules(deps, reader(deps));
  async function inbox(signal?: AbortSignal): Promise<Inbox> {
    const db = book(deps);
    const ids = (await db.read('index', 'rule'))?.body.ids ?? [];
    const { config } = await deps.settings(signal);
    const sites = Object.entries(config.jira ?? {}).map(([name, { projects, report }]) => ({
      name,
      projects,
      report: !!report,
    }));
    const rules = [],
      errors: string[] = [];
    for (const id of ids) {
      signal?.throwIfAborted();
      try {
        rules.push(await view(deps, await loadRule(db, id)));
      } catch {
        errors.push('読めない受付設定があります。保存先を確認してください (' + id.slice(0, 12) + ')');
      }
    }
    return { rules, sites, choices: await choices(deps, signal), ...(errors.length ? { errors } : {}) };
  }
  async function check(signal?: AbortSignal, force = false) {
    if (!deps.store.registers) return;
    await sweep(signal, force);
    await notifyCompleted(deps, signal, force);
  }
  const service: Automation = {
    ...operations,
    inbox,
    async poll(signal) {
      await check(signal, true);
      return inbox(signal);
    },
    importTicket: (input, by, signal) => importTicket(deps, input, by, signal),
    retryIssue: (id, rev, by, signal) => retryIssue(deps, id, rev, by, signal),
    confirmReport: (id, rev, by, signal, missing) => report(deps, id, rev, by, signal, missing),
  };
  return { service, check };
}
