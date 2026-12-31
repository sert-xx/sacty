'use client';

// 依頼する人に見せたプロジェクトの内容。設定は画面の裏でも読み直されるので、書いている間に替わったことを
// 送る前に見つけ、変更点を示してから押し直してもらう。Git で登録したもの同士の違いは、use-project で比べる。
import { useState } from 'react';
import { joined } from '@/features/contexts/model';
import { limitNote, pullNote, sourcePlace } from '@/features/contexts/overview-model';
import { read, say, text } from '@/lib/locale';
import { lookup } from '@/lib/lookup';
import type { Catalog, CatalogProject, CatalogRecipient, ProjectPreview } from '@/lib/types';
import { rangeChanges, recipientChange } from './registered';
import { runChanges, type RunPlan } from './runs';

interface CommonShown {
  name: string;
  recipients?: CatalogRecipient[];
  /** 実行先とイメージ。要る作業対象が決まらない間はない。 */
  run?: RunPlan;
  /** 規約を選んでいないときに使う既定の規約。人が選んだときと、作業環境か登録した Git で決まるときはない。 */
  context?: string;
}

/** 運用設定に直接書いたプロジェクト。 */
interface DirectShown extends CommonShown {
  project: CatalogProject;
}

/** Git で登録したプロジェクト。url は、定義を読んだ場所。 */
interface RegisteredShown extends CommonShown {
  url: string;
}

export type Shown = DirectShown | RegisteredShown;

const direct = (shown: Shown): shown is DirectShown => 'project' in shown;

/**
 * preview は、Git で登録したプロジェクトを読めたときだけ渡す。渡さず、設定にも直接書いていなければ null。
 * standard は、人が選ばずに決まった規約。人が選んだときは空にする。
 */
export function shownOf(
  { projects, recipients }: Catalog,
  name: string,
  preview?: ProjectPreview,
  run?: RunPlan,
  standard = '',
): Shown | null {
  if (preview) return { name, url: preview.url, recipients: preview.recipients, ...(run && { run }) };
  const project = lookup(projects, name);
  if (!project) return null;
  return { name, project, recipients, ...(run && { run }), ...(standard && { context: standard }) };
}

const same = (before: unknown, after: unknown): boolean => JSON.stringify(before) === JSON.stringify(after);

const lists = [
  [text('作業環境', 'environments'), 'environments'],
  [text('規約', 'rules'), 'contexts'],
  [text('実行先', 'backends'), 'backends'],
  [text('ページの反映先', 'page destinations'), 'pages'],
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
  if (notes && !wasNotes)
    changes.push(
      say(
        'コードを読まない、資料だけのプロジェクトに変わりました',
        'The project now uses only documents and does not read code',
      ),
    );
  if (!notes && (wasNotes || sourcePlace(before) !== sourcePlace(after)))
    changes.push(
      say(
        `コードを読む場所が「${sourcePlace(after)}」に変わりました`,
        `Code is now read from “${sourcePlace(after)}”`,
      ),
    );
  if (!notes && !wasNotes) changes.push(...rangeChanges(rangesOf(before), rangesOf(after)));
  if (!notes && pullNote(before) !== pullNote(after))
    changes.push(
      say(
        `変更の PR の扱いが変わりました。${pullNote(after)}`,
        `The way PRs are created for changes is different now. ${pullNote(after)}`,
      ),
    );
  const limit = limitNote(after);
  if (limit !== limitNote(before))
    changes.push(
      limit
        ? say(`変更の上限が ${limit}に変わりました`, `The limit on changes is now ${limit}`)
        : say('変更の上限がなくなりました', 'There is no limit on changes any more'),
    );
  for (const [title, key] of lists) {
    if (same(before[key], after[key])) continue;
    // 実行先ごとの内容が分かれば、今の選択に関わる作業環境の変更だけを runChanges が示す。
    if (key === 'environments' && before.runs && after.runs) continue;
    const [label, names] = [read(title), joined(after[key])];
    changes.push(
      names
        ? say(`選べる${label}が ${names} に変わりました`, `The available ${label} changed to ${names}`)
        : say(`選べる${label}がなくなりました`, `There are no available ${label} any more`),
    );
  }
  return changes;
}

function recipientChanges(before: Shown['recipients'], after: Shown['recipients']): string[] {
  // 送信先を返さない前の版のサーバーでは、替わったかどうかを言えない。
  return !before || !after || same(before, after) ? [] : [recipientChange(after)];
}

/** 規約は閉じた欄の中にあるので、替わったことに、選べる場所を添える。 */
function standardChanges({ context: before }: Shown, { context: after }: Shown): string[] {
  if (!before || !after || before === after) return [];
  return [
    say(
      `既定の規約が ${before} から ${after} に変わりました。使う規約は「実行の設定・変更範囲」で選べます`,
      `The default rules changed from ${before} to ${after}. You can choose the rules under “Run settings and editable paths”`,
    ),
  ];
}

/** 同じ名前のまま登録の方法が替わると、別の作業先になり得る。依頼の種類によらず、送信先の変更も一緒に示す。 */
function registrationChanges(before: Shown, after: Shown): string[] {
  const receivers = recipientChanges(before.recipients, after.recipients);
  if (!direct(after))
    return [
      say(
        `プロジェクトの登録が、Git（${after.url}）の定義を使うものに変わりました。作業対象と書き込み先を確かめてください`,
        `The project registration now uses the definition in Git (${after.url}). Check the repository and where changes are written`,
      ),
      ...receivers,
    ];
  const { project } = after;
  const moved = say(
    'プロジェクトの登録が、運用設定に直接書いたものに変わりました',
    'The project is now registered directly in the operator settings',
  );
  if (project.source === 'notes')
    return [
      say(
        `${moved}。コードを読まない、資料だけのプロジェクトです`,
        `${moved}. It uses only documents and does not read code`,
      ),
      ...receivers,
    ];
  const place = sourcePlace(project);
  return [
    say(`${moved}。コードを読む場所は「${place}」です`, `${moved}. Code is read from “${place}”`),
    ...receivers,
    say(
      `変更の PR の扱いを確かめてください。${pullNote(project)}`,
      `Check how PRs are created for changes. ${pullNote(project)}`,
    ),
  ];
}

/**
 * 見せた後の変更点。空なら、そのまま送れる。sending は、AI を呼び出す依頼かどうか。
 * 止めるほどの変更かはサーバーが確認値で決める。確認値を返さない前の版では、今までどおり受付に任せる。
 */
export function updatesBetween(before: Shown, after: Shown, sending: boolean): string[] {
  const runs = runChanges(before.run, after.run);
  if (!direct(before) || !direct(after))
    return direct(before) === direct(after) ? runs : [...registrationChanges(before, after), ...runs];
  const receivers = sending ? recipientChanges(before.recipients, after.recipients) : [];
  const [old, now] = [before.project.preview, after.project.preview];
  // 既定の規約、実行先、イメージは、プロジェクトの確認値に含まれない。規約は今の名前を送るので、サーバーも断らない。
  const chosen = [...standardChanges(before, after), ...runs];
  if (old === now) return [...receivers, ...chosen];
  const changes = [...receivers, ...projectChanges(before.project, after.project), ...chosen];
  // サービスが新しくなって確認値を返し始めただけなら、変わったとは言わない。
  if (changes.length || !old || !now) return changes;
  return [say('プロジェクトの設定が変わりました', 'The project settings changed')];
}

export interface Confirmation {
  /** 最後に見せた内容。 */
  shown: Shown | null;
  /** 示している変更点。比べた時の言語の文なので、あるかどうかだけに使い、表示は compared から作る。 */
  changes: string[];
  /** 変更点を示したときに比べたもの。言語を切り替えたら、同じ変更点を今の言語で示す。 */
  compared?: Parameters<typeof updatesBetween>;
  /** 変更点を示した回数。続けて替わったことを、文の違いによらず見分ける。 */
  round?: number;
  /** 断られた後の読み直し。read は、読めた内容をまだ比べていないことを表す。 */
  reading: '' | 'loading' | 'failed' | 'read';
}

/**
 * 人が選び直した実行先や作業環境は、その時の内容を見せたものとする。決まらない間は、前に見せたものを忘れない。
 * 既定の規約は、初めて使うことになった時のものを控え、替わっても黙って改めない。
 */
function repick(last: Confirmation, { context, run }: Shown): Confirmation {
  const { shown } = last;
  if (!shown) return last;
  const picked = run !== undefined && shown.run?.key !== run.key;
  const settled = context !== undefined && shown.context === undefined;
  if (!picked && !settled) return last;
  return { ...last, shown: { ...shown, ...(picked && { run }), ...(settled && { context }) } };
}

/** 替わっていれば、変更点を示した今の内容にする。替わっていなければ、渡したものをそのまま返す。 */
export function compare(last: Confirmation, now: Shown, sending: boolean): Confirmation {
  const { shown } = last;
  const changes = shown ? updatesBetween(shown, now, sending) : [];
  if (!shown || !changes.length) return last;
  // 送信先の変更を示さずに止めたときは、見せたことにせず、AI を呼び出す種類に替えてから示す。
  const untold = !sending && direct(shown) && direct(now);
  const told = untold ? { ...now, recipients: shown.recipients ?? now.recipients } : now;
  const next = told.run || !shown.run ? told : { ...told, run: shown.run };
  const round = (last.round ?? 0) + 1;
  return { ...last, shown: next, changes, compared: [shown, now, sending], round };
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
  const picked = repick(last, now);
  return read ? compare({ ...picked, reading }, now, sending) : picked;
}

export interface ShownLook {
  shown?: Shown;
  changes: string[];
  /** 変更点を示した回数。 */
  round: number;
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
  const { changes, compared, round = 0 } = state;
  return {
    shown: state.shown ?? undefined,
    changes: current && changes.length && compared ? updatesBetween(...compared) : [],
    round,
    loading: now !== null && state.reading === 'loading',
    failed: now !== null && state.reading === 'failed',
    hold,
    reload: () => void reload(),
    expect,
  };
}
