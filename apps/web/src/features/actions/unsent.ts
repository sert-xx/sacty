import type { Api } from '@/lib/api';
import type { Text } from '@/lib/locale';
import type { Detail, HistoryEvent } from '@/lib/types';
import type { DirectionKind, TextKind } from './contract';
import type { ActionFields } from './request';

// 文章と一緒に選んだ項目。
export type Picks = Pick<ActionFields, 'implement' | 'mode' | 'replace'>;

export interface DirectionInput {
  note: string;
  // undefined は「ファイルを絞らない」。空の配列は「絞ると決めたが未選択」。
  paths?: string[];
  picks?: Picks;
}

export interface UnsentInput extends DirectionInput {
  revision: number;
  // 何に向けて書いたか。質問の原文か、そのとき選んでいた内容。画面の言葉は、後で言語を替えても読めるよう対訳で残す。
  question: Text | string;
  // 送っていないか、受理されなかったことが確かな書きかけ。付いていない入力は、送ったが受領を確認できていない。
  draft?: true;
}

const slot = (taskId: string, kind: TextKind) => `${taskId} ${kind}`;

// 書きかけと、受領を確認できなかった入力を、タスクと操作の組ごとに 1 件だけ残す。
// 自動では送らない。再利用するか破棄するかは、必ず人が選ぶ。
export class UnsentStore {
  readonly #entries = new Map<string, UnsentInput>();

  get(taskId: string, kind: TextKind): UnsentInput | undefined {
    return this.#entries.get(slot(taskId, kind));
  }

  keep(taskId: string, kind: TextKind, input: UnsentInput): void {
    this.#entries.set(slot(taskId, kind), input);
  }

  // 書いている途中の入力を残す。受領を確認できていない入力があれば、その書き直しとして扱い、書きかけに戻さない。
  write(taskId: string, kind: TextKind, input: UnsentInput): void {
    const entry = this.get(taskId, kind);
    if (entry && !entry.draft) this.edit(taskId, kind, input);
    else if (input.note) this.keep(taskId, kind, { ...input, draft: true });
    else this.discard(taskId, kind);
  }

  // 送信失敗後の書き直しを反映する。欄を空にしても、絞り込みを外しても、残した値は消さない。
  edit(
    taskId: string,
    kind: TextKind,
    { note, paths, picks, question }: DirectionInput & { question?: Text | string },
  ): void {
    const entry = this.get(taskId, kind);
    if (!entry) return;
    this.keep(taskId, kind, {
      ...entry,
      note: note || entry.note,
      paths: paths?.length ? paths : entry.paths,
      // 選んだ項目の説明は question に書くので、選び直したら一緒に替える。
      ...(picks && { picks, question: question ?? entry.question }),
    });
  }

  discard(taskId: string, kind: TextKind): void {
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

// 同じ版の書きかけは、そのまま続きを書ける。版が進んだか、受領が不明なら、先に扱いを選んでもらう。
export const needsChoice = (kept: UnsentInput, revision: number): boolean =>
  !kept.draft || kept.revision !== revision;

// 選んだ項目は、書いたときと同じ版でだけ戻す。違う版では、今の内容を見て選び直してもらう。
export const picksAt = (kept: UnsentInput | undefined, revision: number): Picks =>
  (kept?.revision === revision && kept.picks) || {};

// 送信時の版の直後に保存された同じ種類の記録。これが入力と同じなら受領済みと判断できる。
export function recordAfter(
  history: HistoryEvent[],
  kind: TextKind,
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
// 送っていない書きかけは、送信を確認できなかった入力ではないので含めない。
export function unsentInputs(
  store: UnsentStore,
  { task, history }: Pick<Detail, 'task' | 'history'>,
): UnsentEntry[] {
  return KINDS.flatMap((kind) => {
    const input = store.get(task.id, kind);
    if (!input || input.draft || recordAfter(history, kind, input)?.detail.endsWith(input.note)) return [];
    return [{ kind, input }];
  });
}
