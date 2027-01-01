import type { Match, Rule, GitHubSubscription, JiraSubscription, Followed } from '@sacty/contracts/automation';
import type { Task } from '@sacty/contracts/task';
import { ApplicationError, callPort, describeFailure } from '../errors.js';
import { resolveReview } from '../reviews/target.js';
import { startReview } from '../reviews/intake.js';
import type { Dependencies } from '../service.js';
import { controller, destination, fromIssue, finished } from './requests.js';
import { assertActive, log } from './registry.js';
import { observe } from './drift.js';
import { followPR } from './reviews.js';
import { siteFor, siteId, importTicket } from './tickets.js';
import type { SourceReader } from './rules.js';

export function reader(deps: Dependencies): SourceReader {
  const read: SourceReader['read'] = async (sub, since, signal, expected) => {
    const confirm = (source: string) => {
      if (expected && expected !== source)
        throw new ApplicationError('scope', '対象の登録が変わりました。受付条件を確認してください');
      return source;
    };
    if (sub.kind === 'github') {
      if (!deps.github.feed) throw new ApplicationError('settings', 'GitHub の自動受付を利用できません');
      const feed = deps.github.feed;
      const { github } = await resolveReview(deps, destination(sub), undefined, signal);
      const source = confirm(github);
      return { source, matches: await callPort(() => feed.list(source, sub, since, signal), signal) };
    }
    const { site, api } = await siteFor(deps, sub, signal);
    const source = confirm(siteId(site));
    return { source, matches: await callPort(() => api.search(site, sub, signal), signal) };
  };
  return {
    read,
    async consume(rule, now, signal) {
      const sub = rule.subscription;
      if (sub.kind === 'schedule') throw new ApplicationError('invalid');
      const since = rule.pending.length ? 0 : rule.cursor;
      const { matches } = await read(sub, since, signal, rule.source);
      const errors: string[] = [];
      const excluded = new Set(rule.excluded);
      const followed = new Map(rule.following.map((f) => [f.id, f]));
      for (const match of matches) {
        signal?.throwIfAborted();
        if (excluded.has(match.id)) continue;
        const old = rule.seen[match.id];
        const explicit = rule.pending.includes(match.fingerprint);
        if (sub.kind === 'jira' && old !== match.fingerprint && rule.pending.includes(old) && !explicit) {
          continue;
        }
        const current = followed.get(match.id);
        const rejected = 'invalid:' + match.fingerprint + ':' + match.updated;
        if (!explicit && old === rejected) continue;
        if (
          current &&
          sub.kind === 'github' &&
          sub.event !== 'issue-label' &&
          match.eligible &&
          (current.observed !== String(match.updated) || old !== match.fingerprint)
        ) {
          current.observed = String(match.updated);
          current.requested ||= old !== match.fingerprint;
          delete current.check_after;
          delete current.quiet;
        }
        if (!explicit && old === match.fingerprint && !current) continue;
        try {
          await assertActive(deps, rule);
          if (!match.eligible) {
            if (old !== match.fingerprint)
              log(rule, {
                at: now,
                key: match.key,
                status: 'skipped',
                detail: match.reason ?? '依頼元を確認できません',
              });
          } else if (current && sub.kind === 'github' && sub.event === 'issue-label') {
            if (current.observed !== String(match.updated)) {
              const task = (await deps.tasks.get(current.task)).task;
              const issue = await callPort(
                () => deps.github.issue(rule.source, Number(match.id), signal),
                signal,
              );
              await observe(deps, task, issue.title.trim(), issue.body.trim());
              current.observed = String(match.updated);
              if (issue.title.trim() !== task.input.title || issue.body.trim() !== task.input.request)
                log(rule, {
                  key: match.key,
                  status: 'changed',
                  detail: '本文が更新されました。元の依頼は変更していません',
                  task: task.id,
                  at: now,
                });
            }
          } else if (
            explicit ||
            (old !== match.fingerprint && match.at >= Math.floor(rule.since / 1000) * 1000)
          ) {
            if (sub.kind === 'jira' || !current) await take(deps, rule, sub, match, now, current, signal);
          }
          rule.seen[match.id] = match.fingerprint;
          rule.pending = rule.pending.filter((key) => key !== match.fingerprint);
        } catch (error) {
          if (error instanceof ApplicationError && error.code === 'conflict') await assertActive(deps, rule);
          const reason = describeFailure(error).message;
          log(rule, { at: now, status: 'failed', key: match.key, detail: reason });
          if (error instanceof ApplicationError && error.code === 'invalid') {
            rule.seen[match.id] = rejected;
            rule.pending = rule.pending.filter((key) => key !== match.fingerprint);
          } else errors.push(match.key + ' · ' + reason);
        }
      }
      // A selected item that has disappeared is never silently replaced.
      const missing = rule.pending.filter((value) => !matches.some((m) => m.fingerprint === value));
      if (missing.length) {
        if (sub.kind === 'jira') {
          const dropped = Object.keys(rule.seen).filter((id) => missing.includes(rule.seen[id]));
          rule.excluded = [...new Set([...(rule.excluded ?? []), ...dropped])];
        }
        log(rule, {
          at: now,
          status: 'skipped',
          key: 'past',
          detail: '選択後に条件が変わった ' + missing.length + ' 件は取り込まず、再確認を待ちます',
        });
        rule.pending = rule.pending.filter((value) => !missing.includes(value));
      }
      for (const item of [...rule.following]) {
        signal?.throwIfAborted();
        try {
          await assertActive(deps, rule);
          const task = (await deps.tasks.get(item.task)).task;
          const follow =
            sub.kind === 'github' && sub.event !== 'issue-label'
              ? await followPR(deps, rule, sub, item, task, now, signal)
              : !finished(task);
          if (!follow) rule.following = rule.following.filter((f) => f !== item);
        } catch (error) {
          errors.push(describeFailure(error).message);
        }
      }
      if (errors.length) throw new ApplicationError('external', errors[0]);
    },
  };
}
async function take(
  deps: Dependencies,
  rule: Rule,
  sub: GitHubSubscription | JiraSubscription,
  match: Match,
  now: number,
  current?: Followed,
  signal?: AbortSignal,
) {
  const by = controller(rule);
  const auto = { rule: rule.id, actor: match.actor };
  const where = destination(sub);
  let task: Task;
  if (sub.kind === 'jira') {
    const result = await importTicket(
      deps,
      { ...where, site: sub.site, ticket: match.key, report: sub.report },
      by,
      signal,
      { ...auto, endpoint: rule.source, id: match.id, updated: match.updated, active: rule },
    );
    if ('choice' in result) {
      log(rule, { key: match.key, at: now, status: 'waiting', detail: '対象リポジトリを選択してください' });
      return;
    }
    task = result.task;
  } else if (sub.event === 'issue-label')
    task = await fromIssue(
      deps,
      where,
      rule.source,
      Number(match.id),
      by,
      { kind: 'github', ...auto },
      signal,
      undefined,
      rule,
    );
  else
    task = await startReview(deps, { ...where, url: match.url }, by, signal, auto, () =>
      assertActive(deps, rule),
    );
  const own = task.origin?.rule === rule.id;
  if (!current)
    rule.following.push({
      id: match.id,
      key: match.key,
      task: task.id,
      own,
      observed: String(match.updated),
      requested: own && task.state === 'delivered',
    });
  rule.latest = task.id;
  const existing = !own || !!current;
  const canceled = task.state === 'canceled';
  const detail = canceled
    ? '取り消し済みです。再開には人の操作が必要です'
    : existing
      ? '同じ依頼を確認しました。登録済みの条件は変更しません'
      : '依頼元を照合し、受け付けました';
  log(rule, {
    key: match.key,
    at: now,
    task: task.id,
    status: canceled ? 'skipped' : existing ? 'checked' : 'accepted',
    detail,
  });
}
