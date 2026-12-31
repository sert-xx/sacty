'use client';

// 依頼する人に見せたプロジェクトの内容。設定は画面の裏でも読み直されるので、書いている間に替わったことを
// 送る前に見つけ、変更点を示してから押し直してもらう。Git で登録したもの同士の違いは、use-project で比べる。
import { useState } from 'react';
import { limitNote, pullNote, sourcePlace } from '@/features/contexts/overview-model';
import { lookup } from '@/lib/lookup';
import { recipientNames } from '@/lib/recipients';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';
import { rangeChanges } from './registered';

/** 運用設定に直接書いたプロジェクト。 */
interface DirectShown {
  name: string;
  project: CatalogProject;
  recipients?: CatalogRecipient[];
}

/** Git で登録したプロジェクト。url は、定義を読んだ場所。 */
interface RegisteredShown {
  name: string;
  url: string;
  recipients?: CatalogRecipient[];
}

export type Shown = DirectShown | RegisteredShown;

const direct = (shown: Shown): shown is DirectShown => 'project' in shown;

/** preview は、Git で登録したプロジェクトを読めたときだけ渡す。渡さず、設定にも直接書いていなければ null。 */
export function shownOf(
  { projects, recipients }: Catalog,
  name: string,
  preview?: ProjectPreview,
): Shown | null {
  if (preview) return { name, url: preview.url, recipients: preview.recipients };
  const project = lookup(projects, name);
  return project ? { name, project, recipients } : null;
}

const same = (before: unknown, after: unknown): boolean => JSON.stringify(before) === JSON.stringify(after);

const lists = [
  ['作業環境', 'environments'],
  ['規約', 'contexts'],
  ['実行先', 'backends'],
  ['ページの反映先', 'pages'],
] as const;

/** 設定では、絞っていない範囲を空の一覧で表す。 */
const rangesOf = (project: CatalogProject) => ({
  repository: sourcePlace(project),
  source_paths: project.source_paths.length ? project.source_paths : undefined,
  allowed_paths: project.allowed_paths.length ? project.allowed_paths : undefined,
});

/** 読む場所、範囲、書き込み先は取り違えると困るので先に示す。 */
function projectChanges(before: CatalogProject, after: CatalogProject): string[] {
  const [wasNotes, notes] = [before, after].map(({ source }) => source === 'notes');
  const changes: string[] = [];
  if (notes && !wasNotes) changes.push('コードを読まない、資料だけのプロジェクトに変わりました');
  if (!notes && (wasNotes || sourcePlace(before) !== sourcePlace(after)))
    changes.push(`コードを読む場所が「${sourcePlace(after)}」に変わりました`);
  if (!notes && !wasNotes) changes.push(...rangeChanges(rangesOf(before), rangesOf(after)));
  if (!notes && pullNote(before) !== pullNote(after))
    changes.push(`変更の PR の扱いが変わりました。${pullNote(after)}`);
  const limit = limitNote(after);
  if (limit !== limitNote(before))
    changes.push(limit ? `変更の上限が ${limit}に変わりました` : '変更の上限がなくなりました');
  for (const [label, key] of lists) {
    if (same(before[key], after[key])) continue;
    const names = after[key].join('、');
    changes.push(names ? `選べる${label}が ${names} に変わりました` : `選べる${label}がなくなりました`);
  }
  return changes;
}

function recipientChanges(before: Shown['recipients'], after: Shown['recipients']): string[] {
  // 送信先を返さない前の版のサーバーでは、替わったかどうかを言えない。
  if (!before || !after || same(before, after)) return [];
  const names = recipientNames(after);
  return [names ? `AI の送信先が ${names}に変わりました` : 'AI の送信先がなくなりました'];
}

/** 同じ名前のまま登録の方法が替わると、別の作業先になり得る。依頼の種類によらず、送信先の変更も一緒に示す。 */
function registrationChanges(before: Shown, after: Shown): string[] {
  const receivers = recipientChanges(before.recipients, after.recipients);
  if (!direct(after))
    return [
      `プロジェクトの登録が、Git（${after.url}）の定義を使うものに変わりました。作業対象と書き込み先を確かめてください`,
      ...receivers,
    ];
  const { project } = after;
  const moved = 'プロジェクトの登録が、運用設定に直接書いたものに変わりました';
  if (project.source === 'notes')
    return [`${moved}。コードを読まない、資料だけのプロジェクトです`, ...receivers];
  return [
    `${moved}。コードを読む場所は「${sourcePlace(project)}」です`,
    ...receivers,
    `変更の PR の扱いを確かめてください。${pullNote(project)}`,
  ];
}

/**
 * 見せた後の変更点。空なら、そのまま送れる。sending は、AI を呼び出す依頼かどうか。
 * 止めるほどの変更かはサーバーが確認値で決める。確認値を返さない前の版では、今までどおり受付に任せる。
 */
export function updatesBetween(before: Shown, after: Shown, sending: boolean): string[] {
  if (!direct(before) || !direct(after))
    return direct(before) === direct(after) ? [] : registrationChanges(before, after);
  const receivers = sending ? recipientChanges(before.recipients, after.recipients) : [];
  const [old, now] = [before.project.preview, after.project.preview];
  if (old === now) return receivers;
  const changes = [...receivers, ...projectChanges(before.project, after.project)];
  // サービスが新しくなって確認値を返し始めただけなら、変わったとは言わない。
  return changes.length || !old || !now ? changes : ['プロジェクトの設定が変わりました'];
}

export interface Confirmation {
  /** 最後に見せた内容。 */
  shown: Shown | null;
  /** 示している変更点。 */
  changes: string[];
  /** 断られた後の読み直し。read は、読めた内容をまだ比べていないことを表す。 */
  reading: '' | 'loading' | 'failed' | 'read';
}

/** 替わっていれば、変更点を示した今の内容にする。替わっていなければ、渡したものをそのまま返す。 */
export function compare(last: Confirmation, now: Shown, sending: boolean): Confirmation {
  const { shown } = last;
  const changes = shown ? updatesBetween(shown, now, sending) : [];
  if (!shown || !changes.length) return last;
  // 送信先の変更を示さずに止めたときは、見せたことにせず、AI を呼び出す種類に替えてから示す。
  const untold = !sending && direct(shown) && direct(now);
  const next = untold ? { ...now, recipients: shown.recipients ?? now.recipients } : now;
  return { ...last, shown: next, changes };
}

/**
 * 設定か選択が替わった後の状態。選んだプロジェクトは、その時の内容を見せたものとする。
 * 画面の裏で設定が替わっただけなら見せた内容を改めず、送る時に見つける。断られた後は、押し直す前に示す。
 */
export function advance(last: Confirmation, now: Shown | null, sending: boolean): Confirmation {
  if (!now) return last;
  // Git で登録したものは、読めたときだけ渡される。設定の読み直しの結果は待たない。
  const read = last.reading === 'read' || (last.reading !== '' && !direct(now));
  const reading = read ? '' : last.reading;
  if (last.shown?.name !== now.name) return { shown: now, changes: [], reading };
  return read ? compare({ ...last, reading }, now, sending) : last;
}

export interface ShownLook {
  shown?: Shown;
  changes: string[];
  loading: boolean;
  /** 断られた後に、今の内容をまだ読めていない。 */
  failed: boolean;
  /** 今は送らないなら true。必要なら読み直すか、変更点を示す。 */
  hold: () => boolean;
  reload: () => void;
  /** Git で登録したプロジェクトを読み直すときに呼ぶ。次に読めた内容の変更点を、押し直す前に示す。 */
  expect: () => void;
}

/**
 * now は今の内容で、プロジェクトが決まらない間と、Git で登録したものを読めていない間は null。
 * kept は、画面を移る前に見せた内容。refresh は、設定を読み直し、読めたかを返す。
 */
export function useShown(
  now: Shown | null,
  sending: boolean,
  kept: Shown | undefined,
  refresh: () => Promise<boolean>,
): ShownLook {
  const [stored, setState] = useState<Confirmation>(() =>
    advance({ shown: kept ?? null, changes: [], reading: '' }, now, sending),
  );
  const state = advance(stored, now, sending);
  if (state !== stored) setState(state);

  const reload = async () => {
    // 読み直す前の変更点を、断られた理由の代わりに見せ続けない。
    setState((last) => ({ ...last, changes: [], reading: 'loading' }));
    const read = await refresh();
    setState((last) => ({ ...last, reading: read ? 'read' : 'failed' }));
  };
  const expect = () => setState((last) => ({ ...last, changes: [], reading: 'read' }));
  const hold = () => {
    if (!now) {
      // 今の内容がなければ、送る前の点検で止まる。読めた後に、もう一度止めずに済ませる。
      expect();
      return false;
    }
    if (state.reading === 'loading') return true;
    if (state.reading === 'failed') {
      void reload();
      return true;
    }
    const next = compare(state, now, sending);
    if (next !== state) setState(next);
    return next !== state;
  };
  // 登録の方法が替わる前に示した変更点を、今の内容の変更点として見せない。
  const current = now !== null && state.shown !== null && direct(state.shown) === direct(now);
  return {
    shown: state.shown ?? undefined,
    changes: current ? state.changes : [],
    loading: now !== null && state.reading === 'loading',
    failed: now !== null && state.reading === 'failed',
    hold,
    reload: () => void reload(),
    expect,
  };
}
