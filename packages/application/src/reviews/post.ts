import { newId } from '@sacty/contracts/digest';
import type {
  ReviewIntent,
  ReviewOperations,
  ReviewSelection,
  ReviewRound,
  ReviewFinding,
  ReviewMessage,
} from '@sacty/contracts/reviews';
import type { Creator, Task } from '@sacty/contracts/task';
import { sameRevision } from '@sacty/domain/reviews/assessment';
import { riskText } from '@sacty/domain/reviews/risk';
import { ApplicationError, callPort } from '../errors.js';
import type { Dependencies } from '../service.js';
import type { StoredTask } from '../tasks.js';
import { currentPacket, confirmReview, gateway } from './target.js';

const conflict = 'PR、レビュー結果または投稿状況が変わりました。最新の内容を確認してください';
function literal(message: string): string {
  return message
    .replace(/[@#&<>\x60[\]!|\r\n]/g, (part) => (part === '@' ? '＠' : part === '#' ? '＃' : ' '))
    .replaceAll('://', '：//');
}

export function chosen(round: ReviewRound, input: ReviewSelection, posting: boolean): ReviewFinding[] {
  const ids = new Set(input.selected);
  const findings = round.findings.filter(
    (f) => ids.has(f.id) && f.state === 'open' && !f.omitted && (!posting || !f.posted),
  );
  if (
    !round.summary ||
    round.stale ||
    ids.size !== input.selected.length ||
    findings.length !== ids.size ||
    (!posting && !ids.size)
  ) {
    throw new ApplicationError(
      'invalid',
      '未解消の指摘を重複なく選んでください。投稿済みの指摘は再投稿できません',
    );
  }
  return findings;
}
function prepare(round: ReviewRound, selection: ReviewSelection, actor: string, at: number): ReviewIntent {
  const findings = chosen(round, selection, true);
  const omitted = selection.omitted?.trim() ?? '';
  const skipped = round.findings.some(
    (item) => item.state === 'open' && !item.omitted && !item.posted && !selection.selected.includes(item.id),
  );
  if ((skipped && !omitted) || omitted.length > 500)
    throw new ApplicationError('invalid', '見送る指摘がある場合は理由を500文字以内で記入してください');
  if (!round.risk || !round.summary) throw new ApplicationError('not_ready');
  if (
    !findings.length &&
    (round.findings.some((f) => f.state === 'waiting' || f.state === 'unsupported' || f.posted) ||
      round.omissions.length)
  )
    throw new ApplicationError(
      'not_ready',
      '未確認、判断待ちまたは既に伝えた指摘があります。指摘なしの投稿は行いません',
    );
  const op = newId();
  const intro =
    skipped || round.findings.some((f) => f.omitted)
      ? '採用した指摘のみを掲載します。'
      : literal(round.summary);
  const message: ReviewMessage = {
    body: [
      '## Sacty review · ' + round.head.slice(0, 12),
      intro,
      ...riskText(round.risk).split('\n').map(literal),
      '<!-- sacty-review:' + op + ' -->',
    ].join('\n\n'),
    comments: findings.map((f) => ({
      path: f.path,
      line: f.line,
      body: literal(f.fact) + '\n\n' + literal(f.impact),
    })),
  };
  return { op, actor, at, message, selected: selection.selected, omitted, status: 'pending' };
}

async function changed(deps: Dependencies, stored: StoredTask, by: Creator): Promise<never> {
  const next = structuredClone(stored.task),
    latest = next.external_review?.rounds.at(-1);
  if (!latest) throw new ApplicationError('snapshot');
  latest.stale = true;
  await deps.tasks.save(stored, next, {
    by,
    event: { kind: 'review_stale', detail: '投稿前に比較対象、返信またはCIが変わったため投稿を見送りました' },
  });
  throw new ApplicationError('conflict', conflict);
}

async function reconcile(
  deps: Dependencies,
  stored: StoredTask,
  by: Creator,
  signal?: AbortSignal,
  manual = false,
): Promise<Task> {
  const next = structuredClone(stored.task),
    round = next.external_review?.rounds.at(-1),
    intent = round?.publication;
  if (!round || !intent || intent.status !== 'pending') throw new ApplicationError('conflict', conflict);
  const api = gateway(deps);
  const receipt = await callPort(() => api.findComment(round, intent.message, intent.actor, signal), signal);
  if (!receipt && manual && deps.now() - intent.at >= 600_000) {
    // A complete, authoritative read and an explicit human reconciliation are both required.
    intent.status = 'refused';
    return (
      await deps.tasks.save(stored, next, {
        by,
        event: {
          kind: 'review_not_found',
          detail: '10分以上経過して全件を照合し、反映を確認できませんでした。再投稿には新しい選択が必要です',
        },
      })
    ).task;
  }
  if (!receipt)
    throw new ApplicationError(
      'external',
      '投稿結果が不明です。再送せず、時間を置いて同じ投稿を照合してください',
    );
  const revision = await callPort(() => api.revision(round, signal), signal);
  intent.receipt = receipt;
  const current =
    revision.open &&
    revision.head === round.head &&
    revision.base === round.base &&
    revision.ref === round.ref &&
    revision.branch === round.branch &&
    revision.fork === round.fork;
  intent.status = current ? 'posted' : 'superseded';
  if (!current) round.stale = true;
  for (const finding of round.findings) {
    if (finding.state !== 'open' || finding.posted || finding.omitted) continue;
    if (intent.selected.includes(finding.id)) finding.posted = receipt.id;
    else finding.omitted = intent.omitted;
  }
  const event = {
    kind: 'review_' + intent.status,
    detail: current
      ? '選択した指摘だけを一件のレビューとして確認しました'
      : '投稿中にPRが更新されました。投稿は旧版向けです。再レビューしてください',
  };
  return (await deps.tasks.save(stored, next, { event, by })).task;
}

export function reviewPosting(
  deps: Dependencies,
): Pick<ReviewOperations, 'postReview' | 'reconcileReview' | 'stopReviewPost'> {
  return {
    async postReview(id, selection, by, signal) {
      const stored = await deps.tasks.get(id);
      const next = structuredClone(stored.task),
        round = next.external_review?.rounds.at(-1);
      if (
        !round ||
        next.state !== 'delivered' ||
        selection.revision !== next.revision ||
        round.stale ||
        (round.publication && round.publication.status !== 'refused')
      ) {
        throw new ApplicationError('conflict', conflict);
      }
      const api = gateway(deps);
      const packet = await currentPacket(deps, stored.task, signal);
      if (!sameRevision(round, packet)) return changed(deps, stored, by);
      const actor = await callPort(() => api.actor(round.github, signal), signal);
      const intent = prepare(round, selection, actor, deps.now());
      round.publication = intent;
      const submitted = await deps.tasks.save(stored, next, {
        by,
        event: { kind: 'review_sending', detail: '投稿先と選択した指摘を記録しました' },
      });
      try {
        await api.comment(round, intent.message, signal);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'refused') {
          const failed = structuredClone(submitted.task);
          const posting = failed.external_review?.rounds.at(-1)?.publication;
          if (!posting) throw new ApplicationError('snapshot');
          posting.status = 'refused';
          await deps.tasks.save(submitted, failed, {
            by,
            event: { kind: 'review_refused', detail: 'GitHub がレビュー投稿を拒否しました' },
          });
          throw new ApplicationError(
            'external',
            'GitHub が投稿を拒否しました。権限、対象行、下書き中のレビューを確認してください',
          );
        }
        // A lost response is not a rejection. An explicit reconciliation never resends.
      }
      return reconcile(deps, submitted, by, AbortSignal.timeout(60_000));
    },
    async stopReviewPost(id, revision, by) {
      const stored = await deps.tasks.get(id),
        next = structuredClone(stored.task);
      const round = next.external_review?.rounds.at(-1),
        intent = round?.publication;
      if (next.revision !== revision || !round || intent?.status !== 'pending')
        throw new ApplicationError('conflict');
      if (deps.now() - intent.at < 600_000)
        throw new ApplicationError('conflict', '送信開始から10分経過後に照合を打ち切れます');
      intent.status = 'unresolved';
      for (const item of round.findings) {
        if (item.state === 'open' && !item.omitted && !item.posted)
          item.omitted = intent.selected.includes(item.id)
            ? '投稿結果が不明のため再送しません'
            : intent.omitted;
      }
      return (
        await deps.tasks.save(stored, next, {
          event: {
            kind: 'review_abandoned',
            detail: '投稿結果は不明です。再送せずに照合を終了しました。PR 上の投稿を確認してください',
          },
          by,
        })
      ).task;
    },
    async reconcileReview(id, revision, by, signal) {
      const stored = await deps.tasks.get(id);
      if (stored.task.revision !== revision) throw new ApplicationError('conflict');
      await confirmReview(deps, stored.task, signal);
      return reconcile(deps, stored, by, signal, true);
    },
  };
}
