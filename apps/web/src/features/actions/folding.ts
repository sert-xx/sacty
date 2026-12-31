import { pullPhase, watchFailed } from '@/lib/publication';
import type { Task } from '@/lib/types';
import type { ActionLayout } from './available';
import type { ActionName } from './contract';

/**
 * 狭い画面で、開くまで「ほかの操作」に隠す補助の操作。広い画面では、いつも全部を並べる。
 * linked は、PR を開くリンクも並ぶか。次に進める操作と、そのリンクは隠さない。
 */
export function foldedActions(
  { primary, secondary, minor }: ActionLayout,
  task: Task,
  linked: boolean,
): ActionName[] {
  // PR が閉じたときや自動で確かめられないときは、照合が復旧の操作になるので隠さない。
  const watched = pullPhase(task) === 'open' && !watchFailed(task);
  const extra = [
    ...minor.filter((name) => name !== 'reconcile' || watched),
    ...secondary.filter((name) => name === 'download'),
  ];
  const leading =
    secondary.filter((name) => name !== 'download').length + Number(primary !== undefined) + Number(linked);
  // 少ないときは、隠しても低くならないので、そのまま並べる。
  const crowded = extra.length > 1 || leading > 2;
  return leading > 0 && crowded ? extra : [];
}
