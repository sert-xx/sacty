import type { Creator } from '@sacty/contracts/task';
import type { Automation, Match, Preview, Rule, Subscription } from '@sacty/contracts/automation';
import { digest, newId } from '@sacty/contracts/digest';
import { isStoreError } from '@sacty/contracts/store';
import { registration, ruleAction, validateRule } from '@sacty/domain/automation/inputs';
import { dueSlot, upcoming } from '@sacty/domain/automation/calendar';
import { ApplicationError, checkInput, describeFailure } from '../errors.js';
import type { Dependencies } from '../service.js';
import { identified } from '../person.js';
import { book, loadRule, log, putIndexed, view } from './registry.js';
import { claimedKey, runSchedule, scheduleBinding } from './schedule.js';

export interface SourceReader {
  read(
    sub: Exclude<Subscription, { kind: 'schedule' }>,
    since: number,
    signal?: AbortSignal,
    expected?: string,
  ): Promise<{ source: string; matches: Match[] }>;
  consume(rule: Rule, now: number, signal?: AbortSignal): Promise<void>;
}
type Stored = { body: Rule; revision: number };
export function rules(deps: Dependencies, external: SourceReader) {
  async function preview(input: Subscription, signal?: AbortSignal): Promise<Preview> {
    const sub = checkInput(() => validateRule(input));
    const { source, matches } =
      sub.kind === 'schedule'
        ? { source: await scheduleBinding(deps, sub, signal), matches: [] }
        : await external.read(sub, 0, signal);
    return {
      source,
      matches,
      digest: digest([sub, source]),
      upcoming: sub.kind === 'schedule' ? upcoming(sub.calendar, deps.now()) : [],
    };
  }
  async function save(record: Stored): Promise<Stored> {
    const { body, revision } = record;
    await book(deps).commit([{ kind: 'rule', id: body.id, revision, body }]);
    return { body, revision: revision + 1 };
  }
  /** A claim is short and durable. No network operation holds a DB transaction. */
  async function run(
    record: Stored,
    signal?: AbortSignal,
    action?: 'scan' | 'run',
    by?: Creator,
  ): Promise<Stored> {
    const { body: rule } = record;
    const sub = rule.subscription;
    const now = deps.now();
    if (rule.paused !== undefined) {
      if (action) throw new ApplicationError('conflict', 'この受付は休止中です');
      return record;
    }
    if (rule.claim && rule.claim.until > now) {
      if (action) throw new ApplicationError('conflict', 'この受付は処理中です');
      return record;
    }
    if (!action && !rule.claim && rule.next_check && rule.next_check > now) return record;
    if (action === 'run' && sub.kind !== 'schedule')
      throw new ApplicationError('invalid', '今すぐ試行できるのは定期予定だけです');
    const old = rule.claim;
    const manual = old ? old.manual : action === 'run';
    const slot =
      old?.slot ??
      (sub.kind === 'schedule'
        ? manual
          ? now
          : (rule.delayed_slot ?? dueSlot(sub.calendar, rule.cursor, now))
        : undefined);
    if (sub.kind === 'schedule' && slot === undefined) return record;
    const owner = old?.by ?? (by && identified(by));
    rule.claim = { nonce: newId(), until: now + 180_000, slot, manual, by: owner };
    const saved = await save(record);
    const limit = AbortSignal.timeout(150_000);
    const stop = signal ? AbortSignal.any([signal, limit]) : limit;
    try {
      stop.throwIfAborted();
      if (sub.kind === 'schedule') await runSchedule(deps, rule, sub, now, owner, stop);
      else await external.consume(rule, now, stop);
      stop.throwIfAborted();
      if (!manual) {
        rule.cursor = slot ?? now;
        delete rule.delayed_slot;
      }
      delete rule.problem;
    } catch (error) {
      // If this process was stopped, a later one checks the same task key.
      if (signal?.aborted || isStoreError(error, 'database')) throw error;
      rule.problem = describeFailure(error).message;
      log(rule, {
        status: 'failed',
        key: slot ? new Date(slot).toISOString() : 'scan',
        at: now,
        detail: rule.problem,
        actor: owner,
      });
      if (sub.kind === 'schedule' && !manual && slot !== undefined) {
        // One transient retry of the same durable slot. Future dates are never consumed by this failure.
        if (rule.delayed_slot === undefined) rule.delayed_slot = slot;
        else {
          delete rule.delayed_slot;
          rule.cursor = slot;
        }
      }
    }
    if (sub.kind === 'schedule') {
      if (!manual && slot !== undefined) rule.last_slot = slot;
      rule.next_check = rule.delayed_slot !== undefined ? now + 120000 : upcoming(sub.calendar, rule.cursor)[0];
    } else rule.next_check = now + (rule.problem ? 120_000 : 60_000);
    rule.checked = now;
    delete rule.claim;
    return save(saved);
  }
  async function sweep(signal?: AbortSignal, force = false): Promise<void> {
    const db = book(deps);
    const ids = (await db.read('index', 'rule'))?.body.ids ?? [];
    for (const id of ids) {
      signal?.throwIfAborted();
      try {
        const active = await loadRule(db, id);
        if (active.body.paused === undefined) await run(active, signal, force ? 'scan' : undefined);
      } catch (error) {
        signal?.throwIfAborted();
        if (isStoreError(error, 'database')) throw error;
        // A damaged registration is also reported by inbox. Continue serving unrelated schedules.
      }
    }
  }
  const operations: Pick<Automation, 'previewSubscription' | 'subscribe' | 'changeRule'> = {
    previewSubscription: preview,
    async subscribe(input, by, signal) {
      const { subscription: sub, preview: expected, past = [] } = checkInput(() => registration(input));
      const start = deps.now();
      const found = await preview(sub, signal);
      if (expected !== found.digest)
        throw new ApplicationError('conflict', '対象または条件が変わりました。もう一度プレビューしてください');
      const permitted = new Set(found.matches.filter((m) => m.eligible).map((m) => m.fingerprint));
      if (past.some((key) => !permitted.has(key)))
        throw new ApplicationError('conflict', '選択した依頼が更新されたか、信頼条件を満たさなくなりました');
      const id = found.digest;
      const rule: Rule = {
        id,
        subscription: sub,
        registered: identified(by),
        source: found.source,
        since: start,
        cursor: start,
        pending: past,
        excluded:
          sub.kind === 'jira'
            ? found.matches.filter((m) => !past.includes(m.fingerprint)).map((m) => m.id)
            : undefined,
        seen: {},
        following: [],
        history: [],
        next_check: found.upcoming[0],
      };
      for (const match of found.matches) rule.seen[match.id] = match.fingerprint;
      log(rule, {
        at: start,
        status: 'checked',
        key: 'start',
        detail: '有効化した時点から受け付けます。選択した過去分 ' + past.length + ' 件',
        actor: rule.registered,
      });
      const current = await putIndexed(book(deps), 'rule', id, rule);
      const added = past.filter((key) => !current.body.pending.includes(key));
      if (!added.length) return view(deps, current);
      if (current.body.claim && current.body.claim.until > deps.now())
        throw new ApplicationError('conflict', '受付の確認中です。処理後にもう一度過去分を選択してください');
      const selected = new Set(found.matches.filter((m) => added.includes(m.fingerprint)).map((m) => m.id));
      current.body.excluded = current.body.excluded?.filter((i) => !selected.has(i));
      for (const match of found.matches)
        if (selected.has(match.id)) current.body.seen[match.id] = match.fingerprint;
      current.body.pending.push(...added);
      delete current.body.next_check;
      log(current.body, {
        status: 'checked',
        key: 'past',
        at: deps.now(),
        detail: '過去分 ' + added.length + ' 件を追加しました',
        actor: identified(by),
      });
      return view(deps, await save(current));
    },
    async changeRule(input, by, signal, scope) {
      const { id, revision, action } = checkInput(() => ruleAction(input));
      const current = await loadRule(book(deps), id);
      if (scope === 'schedule' && current.body.subscription.kind !== 'schedule')
        throw new ApplicationError('scope', '外部からの受付の操作には管理用の接続が必要です');
      if (
        revision !== current.revision &&
        !(action === 'pause' && revision < current.revision && revision >= (current.body.changed_by_user ?? 1))
      )
        throw new ApplicationError('conflict');
      const rule = current.body;
      const now = deps.now();
      if (action === 'run' || action === 'scan') return view(deps, await run(current, signal, action, by));
      const pause = action === 'pause';
      if ((rule.paused !== undefined) === pause) return view(deps, current);
      rule.changed_by_user = current.revision + 1;
      if (pause && rule.subscription.kind === 'schedule')
        rule.interrupted = claimedKey(rule) ?? rule.interrupted;
      delete rule.claim;
      delete rule.delayed_slot;
      if (pause) rule.paused = now;
      else {
        delete rule.paused;
        // A user pause skips calendar slots. External events are still read from the previous successful scan.
        if (rule.subscription.kind === 'schedule') {
          rule.cursor = now;
          rule.next_check = upcoming(rule.subscription.calendar, now)[0];
        } else delete rule.next_check;
      }
      log(rule, {
        at: now,
        key: action,
        status: pause ? 'paused' : 'resumed',
        actor: identified(by),
        detail: pause ? '新規受付を休止しました。進行中の依頼は継続します' : '受付を再開しました',
      });
      return view(deps, await save(current));
    },
  };
  return { operations, sweep };
}
