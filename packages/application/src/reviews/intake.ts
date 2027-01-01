import { digest } from '@sacty/contracts/digest';
import type { ReviewOperations, ReviewRequest } from '@sacty/contracts/reviews';
import type { Creator, Task } from '@sacty/contracts/task';
import { reviewKey, revisionOf, sameRevision } from '@sacty/domain/reviews/assessment';
import { ApplicationError, callPort } from '../errors.js';
import { confirmPermission, WithdrawnError } from '../permission.js';
import { currentGrant, demoImage, incompatibility } from '@sacty/domain/project';
import { replacePin, evidence } from '../evidence.js';
import { prepareTask } from '../intake/prepare.js';
import type { Dependencies } from '../service.js';
import { currentPacket, gateway, owner, parsePull, resolveReview } from './target.js';

export async function startReview(
  deps: Dependencies,
  input: ReviewRequest,
  by: Creator,
  signal?: AbortSignal,
  automatic: { rule: string; actor: string } | false = false,
  beforeCreate?: () => Promise<void>,
): Promise<Task> {
  const { github, number } = parsePull(input.url);
  const key = reviewKey(github, number);
  const existing = await deps.tasks.find(key);
  if (existing) {
    if (
      existing.task.input.project !== input.project ||
      (input.target && input.target !== existing.task.external_review?.target)
    )
      throw new ApplicationError('conflict', '別のプロジェクト、対象でレビュー済みのPRです');
    return existing.task;
  }
  const place = await resolveReview(deps, input, github, signal);
  const address = { github: place.github, number };
  const own = await owner(deps, address, signal);
  if (own) return own;
  const packet = await callPort(() => gateway(deps).snapshot(address, place.paths, [], signal), signal);
  if (!packet.open) throw new ApplicationError('scope', '開いているPRだけがレビューの対象です');
  const { opened, settings, target, paths } = place;
  opened.input.title = 'PR #' + number + ' のレビュー · ' + place.github;
  opened.input.request = '目的、変更範囲、既存動作を差分と照合し、再現できる問題と未確認点を分けてください。';
  const { task, change } = await prepareTask(deps, settings, { ...opened, creator: by }, signal);
  const round = revisionOf(packet, deps.now());
  delete task.pr_first;
  if (automatic) task.origin = { kind: 'github', ...automatic };
  task.external_review = { ...address, rounds: [round], target, paths, ...(automatic && { auto: true }) };
  const input_hash = digest([key, input.project, target ?? '']);
  await beforeCreate?.();
  const stored = await deps.tasks.create({ key, input_hash }, task, {
    ...change,
    event: { kind: 'review_requested', detail: 'PR #' + number + ' の差分を固定しました' },
    objects: [...(change.objects ?? []), evidence(`external-review/${round.snapshot}`, packet)],
  });
  return stored.task;
}
export function reviewIntake(
  deps: Dependencies,
  followup?: string,
): Pick<ReviewOperations, 'reviewPull' | 'diagnoseRepository' | 'refreshReview'> {
  return {
    reviewPull: (input, by, signal) => startReview(deps, input, by, signal),
    async diagnoseRepository(project, target, signal) {
      const place = await resolveReview(deps, { project, target }, undefined, signal);
      return callPort(() => gateway(deps).diagnose(place.github, signal), signal);
    },
    async refreshReview(id, revision, by, signal) {
      const stored = await deps.tasks.get(id);
      const next = structuredClone(stored.task),
        review = next.external_review,
        round = review?.rounds.at(-1);
      if (
        next.revision !== revision ||
        !review ||
        !round ||
        !['delivered', 'blocked', 'canceled'].includes(next.state) ||
        next.active ||
        round.publication?.status === 'pending'
      ) {
        throw new ApplicationError('conflict', '進行中の処理か投稿結果を確認してください');
      }
      const packet = await currentPacket(deps, stored.task, signal);
      const follow = followup ?? round.repair_id;
      if (!packet.open && !follow) throw new ApplicationError('scope', 'このPRは閉じられています');
      if (next.state === 'delivered' && sameRevision(round, packet)) return stored.task;
      const latest = revisionOf(packet, deps.now());
      if (follow) latest.repair_id = follow;
      const known = review.rounds.some((previous) => previous.snapshot === latest.snapshot);
      next.stage = 'respond';
      next.state = 'queued';
      next.retries = 0;
      delete next.problem;
      delete next.unmet;
      const objects = known ? [] : [evidence(`external-review/${latest.snapshot}`, packet)];
      // Validate a fresh execution grant before a new observation on the same backend.
      const pinned = await deps.tasks.pinned(next);
      const settings = await deps.settings(signal);
      const grant = currentGrant(next, pinned, settings);
      const rotate = grant !== undefined && grant.backend.image !== pinned.backend.image;
      try {
        if (rotate) {
          const image = grant.backend.image;
          if (next.workspace || demoImage(image) !== next.demo)
            throw new ApplicationError('scope', 'レビューの実行先と現在の設定を確認してください');
          // Reauthorize only the new image. Other settings must still match the original grant.
          const backend = { ...pinned.backend, image };
          const revised = { ...pinned, backend };
          await confirmPermission(deps, next, revised, signal);
          const reason = incompatibility(backend, backend);
          if (reason) throw new ApplicationError('scope', reason);
          next.base_image = await callPort(() => deps.images.resolve(backend, { image }, signal), signal);
          next.settings_revision = settings.revision;
          objects.push(replacePin(next, revised));
        } else await confirmPermission(deps, next, pinned, signal);
      } catch (error) {
        if (error instanceof WithdrawnError)
          throw new ApplicationError(
            'scope',
            'この PR のレビュー時に許可されたプロジェクト、実行先、AI 接続でのみ続けられます。運用者が設定を確認して復元後、元のレビューを再開してください',
          );
        throw error;
      }
      if (!rotate && latest.snapshot === round.snapshot && !round.summary) {
        // Resume observations only on the same image and snapshot.
        delete round.stale;
      } else {
        round.stale = true;
        review.rounds.push(latest);
      }
      const detail = rotate
        ? '新しいイメージを固定し、差分と返信を最初から照合します'
        : '最新の差分と返信を照合します';
      return (
        await deps.tasks.save(stored, next, {
          event: { kind: 'review_refreshed', detail },
          by,
          objects,
        })
      ).task;
    },
  };
}
