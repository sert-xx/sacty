import type { Api } from '@/lib/api';
import type { Detail, HistoryEvent } from '@/lib/types';
import type { DirectionKind } from './contract';

export interface DirectionInput {
  note: string;
  // undefined は「ファイルを絞らない」。空の配列は「絞ると決めたが未選択」。
  paths?: string[];
}

export interface UnsentInput extends DirectionInput {
  revision: number;
  question: string;
}

const slot = (taskId: string, kind: DirectionKind) => `${taskId} ${kind}`;

// 受領を確認できなかった入力を、タスクと操作の組ごとに 1 件だけ残す。
// 自動では送らない。再利用するか破棄するかは、必ず人が選ぶ。
export class UnsentStore {
  readonly #entries = new Map<string, UnsentInput>();

  get(taskId: string, kind: DirectionKind): UnsentInput | undefined {
    return this.#entries.get(slot(taskId, kind));
  }

  keep(taskId: string, kind: DirectionKind, input: UnsentInput): void {
    this.#entries.set(slot(taskId, kind), input);
  }

  // 送信失敗後の書き直しを反映する。欄を空にしても、絞り込みを外しても、残した値は消さない。
  edit(taskId: string, kind: DirectionKind, { note, paths }: DirectionInput): void {
    const entry = this.get(taskId, kind);
    if (!entry) return;
    this.keep(taskId, kind, {
      ...entry,
      note: note || entry.note,
      paths: paths?.length ? paths : entry.paths,
    });
  }

  discard(taskId: string, kind: DirectionKind): void {
    this.#entries.delete(slot(taskId, kind));
  }
}

// 画面を移っても残し、別の資格情報には引き継がないよう、接続ごとに分ける。
const stores = new WeakMap<Api, UnsentStore>();

export function unsentFor(api: Api): UnsentStore {
  const existing = stores.get(api);
  if (existing) return existing;
  const created = new UnsentStore();
  stores.set(api, created);
  return created;
}

// 送信時の版の直後に保存された同じ種類の記録。これが入力と同じなら受領済みと判断できる。
export function recordAfter(
  history: HistoryEvent[],
  kind: DirectionKind,
  kept: UnsentInput,
): HistoryEvent | undefined {
  return history.find((event) => event.kind === kind && event.revision === kept.revision + 1);
}

export interface UnsentEntry {
  kind: DirectionKind;
  input: UnsentInput;
}

const KINDS: readonly DirectionKind[] = ['revise', 'answer', 'replan'];

// 承認の前に示す、届いていない入力。直後の記録が同じ文で終わるものは受領済みなので除く。
export function unsentInputs(
  store: UnsentStore,
  { task, history }: Pick<Detail, 'task' | 'history'>,
): UnsentEntry[] {
  return KINDS.flatMap((kind) => {
    const input = store.get(task.id, kind);
    if (!input || recordAfter(history, kind, input)?.detail.endsWith(input.note)) return [];
    return [{ kind, input }];
  });
}
