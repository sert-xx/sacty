// 登録を確かめていない依頼。画面を移っても続きを書けるよう、メモリーだけに残す。自動では送らない。
import type { Api } from '@/lib/api';
import { say } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { NewTaskInput, ProjectPreview } from '@/lib/types';
import { blank, type Draft, type Dropped, edited, modeLabels, type Plan, titleOf } from './draft';
import type { Shown } from './use-shown';

/** 画面を開くときの指定。 */
export interface FollowUp {
  source: string;
  project: string;
  target?: string;
  title: string;
  request: string;
}

export interface Seed {
  /** Kept in this tab only. Passing a seed never submits a request. */
  follow?: FollowUp;
  /** 引き継ぐ成果の版。 */
  refs: string[];
  /** 画面で選んでいたプロジェクト。決まっていなければ空。成果を引き継ぐときは使わない。 */
  project: string;
  /** 開発へ進むと明示した操作のときだけ plan。 */
  mode: '' | 'plan';
}

export interface Unfinished {
  followSource?: string;
  id: number;
  /** 引き継ぐ成果の版。ある間は、その成果と同じプロジェクトに固定する。 */
  origin: string[];
  /** 最後に画面で決まっていたプロジェクト。決まっていなければ空。 */
  project: string;
  draft: Draft;
  /** プロジェクトを替えて消え、まだ入力し直していないもの。開き直しても知らせる。 */
  dropped?: Dropped;
  /** 最後に見せた内容。離れている間に、設定に直接書いた内容か登録の方法が替わっていたら、送る前に示す。 */
  shown?: Shown;
  /** Git で登録したプロジェクトの、最後に見せた内容。離れている間に替わっていたら、読めた時に示す。 */
  seen?: ProjectPreview;
}

/** 送った内容。応答を待つ間と、登録できたか分からない間だけある。 */
export interface Sent {
  /** 重複を防ぐ値。サーバーは、同じ値と同じ内容の再送を 1 件の依頼として扱う。 */
  key: string;
  input: NewTaskInput;
  sending: boolean;
  /** 登録できたか分からずに終わった送信がある。 */
  unconfirmed: boolean;
}

/**
 * 欄の代わりに示す、送った記録。current は、今の設定と同じ入力から作った内容。
 * 確認値まで同じなら、欄が送った内容を表しているので null。違えば、今の設定から作った欄は送った内容と食い違う。
 */
export function recordOf({ input }: Sent, current: NewTaskInput): NewTaskInput | null {
  return JSON.stringify(input) === JSON.stringify(current) ? null : input;
}

export function seedDraft({ mode, project, refs, follow }: Seed): Draft {
  const blankDraft = { ...blank(refs), project: refs.length ? '' : project, mode };
  if (!follow || refs.length) return blankDraft;
  return {
    ...blankDraft,
    project: follow.project,
    target: follow.target ?? '',
    title: follow.title,
    request: follow.request,
  };
}

const same = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** 人が何か書いたか、参照を選び直したか。選択欄だけの違いは、残すほどの入力とみなさない。 */
export function written({ draft, origin }: Pick<Unfinished, 'draft' | 'origin'>): boolean {
  const { criteria, issue, paths, refs, request, title } = draft;
  return [request, title, criteria, issue, paths].some((text) => text.trim()) || !same(refs, origin);
}

/**
 * 種類を控えないまま書いてある依頼に、見せている種類を控える。引き継ぐ成果を確かめている間に書いた依頼と、作業環境の
 * 確認では送らずに残した本文が当たる。書く前と、確かめている間は決めず、渡したものをそのまま返す。fixed は projectOf と同じ。
 * 成果を引き継ぐ画面は統括がある間だけ開くので、確かめたのと同時に統括が外れても、開いた時の既定を控える。
 */
export function rememberKind(draft: Draft, origin: string[], plan: Plan, fixed?: string): Draft {
  if (fixed === '' || !written({ draft, origin })) return draft;
  return edited(draft, plan, { mode: draft.mode || (origin.length ? 'ask' : plan.mode) }, fixed);
}

/** 見本から書き換えたか。written と同じく、選択欄だけの違いは数えない。 */
export function rewritten(draft: Draft, example: Draft): boolean {
  const texts = ({ criteria, issue, paths, request, title }: Draft) => [request, title, criteria, issue, paths];
  return !same(texts(draft), texts(example)) || !same(draft.refs, example.refs);
}

/** 開こうとしている依頼の続きか。参照する版、プロジェクト、明示した開発のどれかが違えば、別の依頼とする。 */
function continues({ draft, origin, project, followSource }: Unfinished, seed: Seed): boolean {
  if (followSource !== seed.follow?.source) return false;
  if (!same(origin, seed.refs) || !seed.refs.every((ref) => draft.refs.includes(ref))) return false;
  if (!seed.refs.length && seed.project && project !== seed.project) return false;
  return !seed.mode || draft.mode === seed.mode;
}

/**
 * Issue からの依頼か作業環境の確認では送らない、ほかに書いた依頼。なければ null。
 * 一緒に送らず、登録した後も別の書きかけとして残す。
 */
export function leftover(draft: Draft, { issue, preparing }: Pick<Plan, 'issue' | 'preparing'>): Draft | null {
  if (!issue && !preparing) return null;
  const rest: Draft = preparing ? { ...draft, mode: '' } : { ...draft, source: 'manual', issue: '', shown: '' };
  return [rest.request, rest.title, rest.criteria, rest.issue].some((text) => text.trim()) ? rest : null;
}

/** 一覧で見分けるための名前。書いた題名は訳さない。 */
export function nameOf(draft: Draft): string {
  const issue = draft.issue.trim();
  if (draft.source === 'issue' && issue) return `Issue ${issue}`;
  // 依頼文から種類を選ぶ依頼は、本文がなければ、種類の名前では見分けられない。
  const kind = draft.mode === 'ask' ? '' : lookup(modeLabels, draft.mode);
  return titleOf(draft) || kind || say('本文は未入力', 'No text entered yet');
}

/** 送った依頼の名前。送らなかった本文の題名では示さない。 */
export function sentName({ input: { issue, issue_url, title } }: Sent): string {
  return title ?? `Issue ${issue_url ?? issue}`;
}

export class UnfinishedStore {
  /** 最後に触ったものを末尾に置く。 */
  #entries: Unfinished[] = [];
  readonly #sent = new Map<number, Sent>();
  // A multi-repository form can be closed and reopened after losing its response.
  readonly #bundles = new Map<number, { text: string; key: string; sending: boolean }>();
  /** 登録できたか、破棄した依頼。 */
  readonly #closed = new Set<number>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #last = 0;

  /** 送信の状態と、破棄したことを知らせる。入力のたびには知らせない。 */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly version = (): number => this.#version;

  /** 続きがあれば最後に触ったものを、なければ白紙を返す。 */
  open(seed: Seed): Unfinished {
    return this.#idle().findLast((entry) => continues(entry, seed)) ?? this.fresh(seed);
  }

  fresh(seed: Seed): Unfinished {
    return {
      id: this.#next(),
      origin: [...seed.refs],
      project: '',
      draft: seedDraft(seed),
      ...(seed.follow && { followSource: seed.follow.source }),
    };
  }

  has(id: number): boolean {
    return this.#entries.some((entry) => entry.id === id);
  }

  sent(id: number): Sent | undefined {
    return this.#sent.get(id);
  }

  bundling(id: number) {
    return this.#bundles.get(id)?.sending ?? false;
  }

  beginBundle(id: number, text: string) {
    const last = this.#bundles.get(id);
    if (last?.sending || this.#closed.has(id) || this.#sent.has(id)) return;
    const key = last?.text === text ? last.key : crypto.randomUUID();
    this.#bundles.set(id, { key, text, sending: true });
    this.#changed();
    return key;
  }

  finishBundle(id: number, created: boolean) {
    const submission = this.#bundles.get(id);
    if (!submission) return;
    if (!created) {
      submission.sending = false;
      this.#changed();
      return;
    }
    const entry = this.#entries.find((item) => item.id === id);
    this.discard(id);
    // These single-repository fields did not go into the bundle.
    if (entry && (entry.draft.criteria.trim() || entry.draft.paths.trim()))
      this.keep({ ...entry, id: this.#next() });
  }

  /** 応答を待っている、ほかの依頼。 */
  sending(id: number): Sent[] {
    return [...this.#sent].filter(([other, { sending }]) => sending && other !== id).map(([, sent]) => sent);
  }

  /** 新しく触った順。 */
  others(id: number): Unfinished[] {
    return this.#idle()
      .filter((entry) => entry.id !== id)
      .reverse();
  }

  keep(entry: Unfinished): void {
    // 登録した後に残っていた描画から控え直すと、同じ依頼をもう一度送れてしまう。
    if (this.#closed.has(entry.id)) return;
    const rest = this.#entries.filter(({ id }) => id !== entry.id);
    const sent = this.#sent.has(entry.id);
    // 送った後は入力が止まり、替わった内容も示さない。送る前に見せたものを、今の内容で上書きしない。
    const kept = (sent && this.#entries.find(({ id }) => id === entry.id)) || entry;
    // 送信の結果が分からない間は、本文のない依頼でも送った内容と一緒に残す。
    this.#entries = sent || written(entry) ? [...rest, kept] : rest;
  }

  /**
   * 送信を始める。登録できたか分からない依頼では input を使わず、前と同じ内容を同じ key で送り直す。
   * 送っている間は、開き直した画面に同じ入力を出さず、二重に送らせない。
   */
  begin(id: number, input: NewTaskInput): Sent {
    const first = { key: crypto.randomUUID(), input, unconfirmed: false };
    const sent: Sent = { ...(this.#sent.get(id) ?? first), sending: true };
    this.#sent.set(id, sent);
    this.#changed();
    return sent;
  }

  /**
   * 登録を確かめられなかった送信を終える。最初の送信が断られたときだけ、直して送り直せる。
   * 先の送信が分からないままなら、後の送り直しが断られても key を替えない。
   */
  fail(id: number, refused: boolean): void {
    const sent = this.#sent.get(id);
    if (!sent) return;
    if (refused && !sent.unconfirmed) this.#sent.delete(id);
    else this.#sent.set(id, { ...sent, sending: false, unconfirmed: true });
    this.#changed();
  }

  /** 人が別の依頼にすると明示した。入力を残して、次は新しい key で送る。 */
  separate(id: number): void {
    this.#sent.delete(id);
    this.#changed();
  }

  /** 登録できた依頼を除く。一緒に送らなかった内容だけは、新しい書きかけとして残す。 */
  complete(id: number): void {
    const entry = this.#entries.find((kept) => kept.id === id);
    const input = this.#sent.get(id)?.input;
    this.discard(id);
    if (!entry || !input) return;
    const issue = input.issue !== undefined || input.issue_url !== undefined;
    const rest = leftover(entry.draft, { issue, preparing: input.mode === 'prepare' });
    if (rest) this.keep({ ...entry, id: this.#next(), draft: rest });
  }

  discard(id: number): void {
    this.#entries = this.#entries.filter((entry) => entry.id !== id);
    this.#sent.delete(id);
    this.#bundles.delete(id);
    this.#closed.add(id);
    this.#changed();
  }

  #next(): number {
    this.#last += 1;
    return this.#last;
  }

  #idle(): Unfinished[] {
    return this.#entries.filter(({ id }) => !this.#sent.get(id)?.sending && !this.bundling(id));
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}

// 別の資格情報に引き継がないよう、接続ごとに分ける。
const stores = new WeakMap<Api, UnfinishedStore>();

export function unfinishedFor(api: Api): UnfinishedStore {
  const existing = stores.get(api);
  if (existing) return existing;
  const created = new UnfinishedStore();
  stores.set(api, created);
  return created;
}
