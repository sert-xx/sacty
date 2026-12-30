import type { Revised, State, Task } from '@sacty/contracts/task';
import type { File } from '@sacty/contracts/worktree';

import type { Dependencies } from '../service.js';
import { currentVersion, ifIntact } from '../versions.js';

const presented: ReadonlySet<State> = new Set(['ready', 'approved', 'published', 'blocked']);

/**
 * Relates the current version to the one that a person last sent back, across
 * every automatic repair in between. For display only.
 */
export async function describeRevision(
  deps: Pick<Dependencies, 'tasks'>,
  task: Task,
): Promise<Revised | undefined> {
  const { candidate, sent_back: requests = [] } = task;
  const sent = requests.at(-1);
  if (candidate === undefined || sent === undefined || !presented.has(task.state)) return undefined;

  const origin = `修正依頼（r${sent.revision}）時の版`;
  if (sent.digest === candidate.digest) {
    return { summary: `${origin}と同じ内容です。${verificationNote(task, sent.revision)}` };
  }
  const restored = restoredNote(task);
  const versions = await ifIntact(async () => [
    await deps.tasks.read(task, `version/${sent.candidate_id}`, sent.digest),
    await currentVersion(deps, task),
  ]);
  if (versions === undefined) {
    return {
      summary: `${origin}を確認できないため、そこからの変更は不明です。全体の差分を確認してください。${restored}`,
    };
  }

  // Both changes start from the same base.
  const [before, now] = versions.map(({ delta }) => new Map(Object.entries(delta)));
  const changed = [...now.keys()].filter((name) => !sameChange(before.get(name), now.get(name))).sort();
  const dropped = [...before.keys()].filter((name) => !now.has(name)).sort();
  const summary = `${origin}から変わったファイル ${changed.length} 件、差分から外れたファイル ${dropped.length} 件。${restored}${verificationNote(task, sent.revision)}`;
  const revised: Revised = { summary };
  if (changed.length > 0) revised.changed = changed;
  if (dropped.length > 0) revised.dropped = dropped;
  return revised;
}

/** Null is a deletion. Undefined means that the version leaves the file as it is in the base. */
function sameChange(a: File | null | undefined, b: File | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.data === b.data && (a.executable ?? false) === (b.executable ?? false);
}

/** Answering one request can restore what an earlier one was about. */
function restoredNote({ sent_back: requests = [], candidate }: Task): string {
  const earlier = requests.findLast(({ digest }) => digest === candidate?.digest);
  if (earlier === undefined) return '';
  return `以前の修正依頼（r${earlier.revision}）時の版と同じ内容に戻っています。その指摘が残っていないか確認してください。`;
}

function verificationNote({ checks = [], verifications }: Task, requested: number): string {
  if (checks.length === 0) return '今の版の検証結果はありません。';
  const revision = verifications?.at(-1)?.revision ?? 0;
  return revision > requested
    ? '依頼後に検証を実行しました。'
    : '再検証はせず、依頼前の検証結果を使っています。';
}
