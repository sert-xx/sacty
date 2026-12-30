import type { Result } from '@sacty/contracts/job';
import type { Assessment, Finding } from '@sacty/contracts/policy';
import { validateOpinion, validLens } from '@sacty/domain/policy';
import { checked, criteria, currentDigest, decision, verified } from '@sacty/domain/task';

import { ApplicationError, checkInput } from '../errors.js';
import { evidence } from '../evidence.js';
import type { Dependencies } from '../service.js';
import { finish, type Transition } from '../transitions.js';
import { concludeTrial, repair } from './conclude.js';
import { confirmLocations } from './locations.js';
import { activeAttempt, type Turn } from './turn.js';

/**
 * Adopts the opinion of one reviewer. Without an orchestrator, the conclusion
 * follows from the opinions of all requested reviewers on the same version.
 */
export async function acceptReview(
  deps: Pick<Dependencies, 'tasks'>,
  { task, pinned }: Turn,
  { opinion }: Result,
  signal?: AbortSignal,
): Promise<Transition> {
  const { lens, spec } = activeAttempt(task);
  if (!verified(task)) {
    throw new ApplicationError('invalid', 'レビューの対象が検証した版と一致しません');
  }
  if (!validLens(lens) || decision(task).missing?.includes(lens) !== true) {
    throw new ApplicationError('invalid', '依頼したレビュー観点と一致しません');
  }
  const adopted = checkInput(() => {
    validateOpinion(opinion, criteria(task).length);
    return opinion;
  });
  await confirmLocations(deps, task, adopted.findings, 'change');

  const assessment: Assessment = { lens, digest: currentDigest(task), opinion: adopted };
  const record = evidence(`review/${spec.id}`, assessment);
  const next = structuredClone(task);
  next.reviews = { ...next.reviews, [lens]: assessment };
  next.retries = 0;
  const { verdict, blockers = [] } = decision(next);
  const detail = `${lens} · ${adopted.summary}`;
  switch (verdict) {
    case 'pending':
      return finish(next, 'queued', { kind: 'review', detail }, [record]);
    case 'unsure':
      next.problem = {
        code: 'unsure',
        message: '判断材料が足りない観点があります。回答すると、その観点だけを再確認します。',
      };
      return finish(next, 'blocked', { kind: 'unsure', detail }, [record]);
    case 'change':
      return repair(deps, next, pinned, repairNotes(blockers), record, signal);
    default: {
      if (!checked(next)) throw new ApplicationError('invalid', '確認できない検証結果があります');
      const event = { kind: 'ready', detail: `全観点が合格しました。${adopted.summary}` };
      return concludeTrial(deps, next, pinned, 'ready', event, record, signal);
    }
  }
}

/**
 * Groups the findings by criterion and file. Each keeps its own line and
 * evidence, even if two reviewers describe related symptoms.
 */
function repairNotes(findings: readonly Finding[]): string {
  const sorted = findings.toSorted(
    (a, b) => a.criterion - b.criterion || compareText(a.file, b.file) || a.line - b.line,
  );
  const lines = sorted.flatMap(({ criterion, file, line, detail, evidence: reason }, i) => {
    const previous = sorted.at(i - 1);
    const grouped = i > 0 && previous?.criterion === criterion && previous.file === file;
    const item = `- ${line}行目 · ${detail}（${reason}）`;
    return grouped ? [item] : [`条件${criterion} · ${file}`, item];
  });
  return lines.join('\n');
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
