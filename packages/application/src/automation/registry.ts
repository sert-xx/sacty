import type { Registers, RegisterBook, Store } from '@sacty/contracts/store';
import { isStoreError } from '@sacty/contracts/store';
import type { Rule, RuleView, Activity } from '@sacty/contracts/automation';
import { upcoming } from '@sacty/domain/automation/calendar';
import { ApplicationError } from '../errors.js';
import type { Dependencies } from '../service.js';
export function book({ store }: { store: Store }): RegisterBook {
  if (!store.registers) throw new ApplicationError('settings', '自動受付の記録を利用できない保存先です');
  return store.registers;
}
/** Stop an interrupted scan at the next item. Its final save cannot overwrite an operator's pause. */
export async function assertActive(deps: Dependencies, rule: Rule) {
  const current = await loadRule(book(deps), rule.id);
  if (
    !rule.claim ||
    current.body.claim?.nonce !== rule.claim.nonce ||
    current.body.paused !== undefined ||
    rule.claim.until <= deps.now()
  )
    throw new ApplicationError('conflict', '受付が休止または交代しました');
}
export function log(rule: Rule, activity: Activity): void {
  rule.history = [activity, ...rule.history].slice(0, 50);
}
/** Persist an indexed record and its lookup atomically. Crashing between the two must not lose a rule. */
export async function putIndexed<K extends 'rule' | 'choice'>(
  db: RegisterBook,
  kind: K,
  id: string,
  value: Registers[K],
) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const found = await db.read(kind, id);
    const old = await db.read('index', kind);
    if (old?.body.ids.includes(id) && found) {
      if (kind !== 'choice') return found;
      const before = found.body as Registers['choice'],
        next = value as Registers['choice'];
      if (
        before.ticket.updated > next.ticket.updated ||
        (before.ticket.request === next.ticket.request &&
          before.ticket.title === next.ticket.title &&
          before.ticket.author === next.ticket.author &&
          before.targets.join(',') === next.targets.join(','))
      )
        return found;
      // A refresh may replace only the evidence and available targets, never the requesting identity or opt-in.
      const body = { ...before, ticket: next.ticket, targets: next.targets };
      try {
        await db.commit([{ kind: 'choice', id, revision: found.revision, body }]);
        return { body: body as Registers[K], revision: found.revision + 1 };
      } catch (error) {
        if (!isStoreError(error, 'conflict')) throw error;
        continue;
      }
    }
    const ids = old?.body.ids ?? [];
    try {
      const write = { kind, id, body: value, revision: found?.revision ?? 0 };
      await db.commit([
        { kind: 'index', id: kind, revision: old?.revision ?? 0, body: { ids: [...ids, id] } },
        ...(kind === 'rule'
          ? [{ ...write, kind: 'rule' as const, body: value as Rule }]
          : [{ ...write, kind: 'choice' as const, body: value as Registers['choice'] }]),
      ]);
      return { body: value, revision: write.revision + 1 };
    } catch (error) {
      if (!isStoreError(error, 'conflict')) throw error;
    }
  }
  throw new ApplicationError('conflict');
}

export async function updateIndex(db: RegisterBook, name: string, id: string, add: boolean) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const old = await db.read('index', name);
    const ids = old?.body.ids ?? [];
    if (ids.includes(id) === add) return;
    try {
      await db.commit([
        {
          kind: 'index',
          id: name,
          revision: old?.revision ?? 0,
          body: { ids: add ? [...ids, id] : ids.filter((x) => x !== id) },
        },
      ]);
      return;
    } catch (error) {
      if (!isStoreError(error, 'conflict')) throw error;
    }
  }
  throw new ApplicationError('conflict');
}
export async function loadRule(db: RegisterBook, id: string) {
  const record = await db.read('rule', id);
  if (!record || record.body.id !== id) throw new ApplicationError('invalid', '受付設定が見つかりません');
  return record;
}
export async function view(
  deps: Dependencies,
  { body: rule, revision }: { body: Rule; revision: number },
): Promise<RuleView> {
  const { subscription: sub } = rule;
  const state = rule.latest ? (await deps.tasks.get(rule.latest)).task.state : undefined;
  return {
    ...rule,
    revision,
    state,
    upcoming: sub.kind === 'schedule' && !rule.paused ? upcoming(sub.calendar, deps.now()) : [],
  };
}
