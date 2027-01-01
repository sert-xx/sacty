import type { Revised, RevisedFacts, State, Task } from '@sacty/contracts/task';
import type { File } from '@sacty/contracts/worktree';
import { compact } from '@sacty/domain/input/fields';

import type { Dependencies } from '../service.js';
import { currentVersion, ifIntact } from '../versions.js';

type Checks = NonNullable<RevisedFacts['checks']>;

const presented: ReadonlySet<State> = new Set(['ready', 'approved', 'published', 'blocked']);

const checkNotes: Readonly<Record<Checks, string>> = {
  none: '今の版の検証結果はありません。',
  renewed: '依頼後に検証を実行しました。',
  kept: '再検証はせず、依頼前の検証結果を使っています。',
};

/**
 * Relates the current version to the one that a person last sent back, across
 * every automatic repair in between. For display only. The facts always tell the
 * same as the summary.
 */
export async function describeRevision(
  deps: Pick<Dependencies, 'tasks'>,
  task: Task,
): Promise<Revised | undefined> {
  const { candidate, sent_back: requests = [] } = task;
  const sent = requests.at(-1);
  if (candidate === undefined || sent === undefined || !presented.has(task.state)) return undefined;

  const { revision } = sent;
  const origin = `修正依頼（r${revision}）時の版`;
  const checks = checksSince(task, revision);
  if (sent.digest === candidate.digest) {
    return {
      summary: `${origin}と同じ内容です。${checkNotes[checks]}`,
      facts: { revision, comparison: 'same', checks },
    };
  }
  // Answering one request can restore what an earlier one was about.
  const restored = requests.findLast(({ digest }) => digest === candidate.digest)?.revision;
  const versions = await ifIntact(async () => [
    await deps.tasks.read(task, `version/${sent.candidate_id}`, sent.digest),
    await currentVersion(deps, task),
  ]);
  if (versions === undefined) {
    return {
      summary: `${origin}を確認できないため、そこからの変更は不明です。全体の差分を確認してください。${restoredNote(restored)}`,
      facts: compact<RevisedFacts>({ revision, comparison: 'unknown', restored }),
    };
  }

  // Both changes start from the same base.
  const [before, now] = versions.map(({ delta }) => new Map(Object.entries(delta)));
  const changed = [...now.keys()].filter((name) => !sameChange(before.get(name), now.get(name))).sort();
  const dropped = [...before.keys()].filter((name) => !now.has(name)).sort();
  const revised: Revised = {
    summary: `${origin}から変わったファイル ${changed.length} 件、差分から外れたファイル ${dropped.length} 件。${restoredNote(restored)}${checkNotes[checks]}`,
    facts: compact<RevisedFacts>({ revision, comparison: 'different', restored, checks }),
  };
  if (changed.length > 0) revised.changed = changed;
  if (dropped.length > 0) revised.dropped = dropped;
  return revised;
}

/** Null is a deletion. Undefined means that the version leaves the file as it is in the base. */
function sameChange(a: File | null | undefined, b: File | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.data === b.data && (a.executable ?? false) === (b.executable ?? false);
}

function restoredNote(revision: number | undefined): string {
  if (revision === undefined) return '';
  return `以前の修正依頼（r${revision}）時の版と同じ内容に戻っています。その指摘が残っていないか確認してください。`;
}

function checksSince({ checks = [], verifications }: Task, requested: number): Checks {
  if (checks.length === 0) return 'none';
  return (verifications?.at(-1)?.revision ?? 0) > requested ? 'renewed' : 'kept';
}
